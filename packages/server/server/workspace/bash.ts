import { lstat, realpath, rm, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { KEEP_ENTRIES } from "../utils/paths";
import { stateStore } from "../stores/state";

/**
 * MCP tool `bash`。任意のシェル文字列は受けず、action ごとの handler 表にある操作だけを、
 * 呼び出し元の自分の path の範囲に限って行う。今の action は rm のみ（足す時は HANDLERS に 1 つ足す）。
 */

/** 呼び出し元（MCP の header から決まる）。worker は workerId の worker の dir（<workspace>/<cap の名前>/<worker の id>/。cap の名前は server の記録から引く）が範囲。 */
export interface BashCaller {
  workerId: string;
}

export interface BashArgs {
  action: string;
  paths: string[];
  recursive?: boolean | undefined;
}

export interface BashResult {
  removed: string[];
  skipped: Array<{ path: string; reason: string }>;
}

/** 1 回に受ける path の件数と、1 path の長さの上限（mcp.ts の zod で使う）。 */
export const MAX_BASH_PATHS = 100;
export const MAX_BASH_PATH_LENGTH = 1024;

// -- /mcp route との橋渡し -------------------------------------------------------

let workspace: string | undefined;

/** daemon が起動後に設定する。未設定の間（起動中・終了中）の bash は拒否する。 */
export function setBashWorkspace(w: string | undefined): void {
  workspace = w;
}

export function getBashWorkspace(): string | undefined {
  return workspace;
}

// -- rm ----------------------------------------------------------------------------

const PROTECTED_MSG = ".git は worktree の記録（cap の origin を指す）なので消せない";

const errCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isMissing = (e: unknown): boolean => errCode(e) === "ENOENT" || errCode(e) === "ENOTDIR";
const isInside = (root: string, p: string): boolean => p === root || p.startsWith(root + sep);
const isProtected = (name: string | undefined): boolean => name !== undefined && KEEP_ENTRIES.includes(name.toLowerCase());

type Rejected = { reason: string };
type Identity = { dev: number; ino: number; reason: string };

/**
 * 守る物の実体（dev と ino）: 範囲の dir そのものと、その直下の KEEP_ENTRIES（在る物だけ）。
 * 名前の比べ（toLowerCase）は file system の名前の同一視と一致しない（HFS+ は U+200C などの文字を無視し、
 * APFS は ſ を s と同じに扱う）ので、最後は実体で比べる。
 */
async function protectedIdentities(realRoot: string): Promise<Identity[]> {
  const root = await lstat(realRoot);
  const out: Identity[] = [{ dev: root.dev, ino: root.ino, reason: "path の dir そのものは消せない" }];
  for (const name of KEEP_ENTRIES) {
    try {
      const s = await lstat(join(realRoot, name));
      out.push({ dev: s.dev, ino: s.ino, reason: PROTECTED_MSG });
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
  }
  return out;
}

/**
 * path 1 つを消す。判定の順序:
 *  1. 文字列の検査（NUL・絶対パス・~・drive・バックスラッシュ）
 *  2. 範囲の決定（自分の worker の dir。server の記録（cap の state.json）から引く）
 *  3. 字面の正規化（`.` と空を落とし、`..` は拒否）。何も残らない = path そのもの → 拒否
 *  4. 先頭要素が KEEP_ENTRIES（.git。大文字小文字を区別しない）なら拒否
 *  5. 親を realpath で解決し、範囲の realpath の中か確認（symlink 経由の脱出を拒否）。解決後の先頭要素も 4 と同じ検査
 *  6. 対象を lstat（symlink は辿らない）。守る物（範囲の dir そのもの・KEEP_ENTRIES）と同じ実体（dev と ino）なら拒否
 *     （大文字小文字を区別しない・文字を無視する file system で、4・5 の名前の検査をすり抜ける別名を止める。hard link も同じ実体）。
 *     dir は recursive: true の時だけ
 *  7. 削除の直前に lstat と親の realpath を取り直し、5・6 の結果と同じか確認（TOCTOU の窓を狭める）
 *  8. 非 dir は unlink（symlink は link 自体）、dir は rm recursive（node の rm は symlink を辿らない）
 */
async function rmOne(rootDir: string, raw: string, recursive: boolean): Promise<Rejected | null> {
  if (raw.includes("\0")) return { reason: "NUL 文字は不可" };
  if (raw.startsWith("/")) return { reason: "絶対パスは不可（自分の path からの相対で指定する）" };
  if (raw.startsWith("~")) return { reason: "~ は不可" };
  if (/^[A-Za-z]:/.test(raw)) return { reason: "drive 指定は不可" };
  if (raw.includes("\\")) return { reason: "バックスラッシュは不可" };

  const segs = raw.split("/").filter((s) => s !== "" && s !== ".");
  if (segs.includes("..")) return { reason: ".. は不可" };
  if (segs.length === 0) return { reason: "path の dir そのものは消せない" };
  if (isProtected(segs[0])) return { reason: PROTECTED_MSG };

  let realRoot: string;
  let realParent: string;
  try {
    realRoot = await realpath(rootDir);
    realParent = await realpath(join(rootDir, ...segs.slice(0, -1)));
  } catch (e) {
    return { reason: isMissing(e) ? "存在しない" : errMsg(e) };
  }
  if (!isInside(realRoot, realParent)) return { reason: "範囲外（symlink を辿ると自分の path の外に出る）" };
  const full = join(realParent, segs[segs.length - 1] as string);
  if (isProtected(relative(realRoot, full).split(sep)[0])) return { reason: PROTECTED_MSG };

  let st;
  let keep: Identity[];
  try {
    st = await lstat(full);
    keep = await protectedIdentities(realRoot);
  } catch (e) {
    return { reason: isMissing(e) ? "存在しない" : errMsg(e) };
  }
  const same = keep.find((k) => k.dev === st.dev && k.ino === st.ino);
  if (same) return { reason: same.reason };
  const isDir = st.isDirectory();
  if (isDir && !recursive) return { reason: "dir は recursive: true が必要" };

  try {
    const st2 = await lstat(full);
    const parent2 = await realpath(join(rootDir, ...segs.slice(0, -1)));
    if (parent2 !== realParent || st2.ino !== st.ino || st2.dev !== st.dev) return { reason: "検査の後で path が変わったので消さない" };
    if (isDir) await rm(full, { recursive: true, force: false });
    else await unlink(full);
  } catch (e) {
    return { reason: isMissing(e) ? "存在しない" : errMsg(e) };
  }
  return null;
}

async function actionRm(ws: string, caller: BashCaller, args: BashArgs): Promise<BashResult> {
  const out: BashResult = { removed: [], skipped: [] };
  // 自分の worker の dir。記録に無い worker（旧い workers/ の worker を含む）は範囲が決まらないので全部断る
  const hit = await stateStore(ws).findByWorkerId(caller.workerId);
  for (const p of args.paths) {
    const rejected = hit === undefined ? { reason: `worker の記録が無い: ${caller.workerId}` } : await rmOne(hit.dir, p, args.recursive === true);
    if (rejected === null) out.removed.push(p);
    else out.skipped.push({ path: p, reason: rejected.reason });
  }
  return out;
}

type Handler = (ws: string, caller: BashCaller, args: BashArgs) => Promise<BashResult>;

/** action ごとの handler。action を足す時はここに足す（範囲の判定は action の中で rmOne と同じ流儀で行う）。 */
const HANDLERS: Readonly<Record<string, Handler>> = Object.freeze({ rm: actionRm });

/** action を handler 表で引いて実行する。未知の action は投げる。引数の形（件数・長さ）は呼び出し側の zod が見る。 */
export async function runBash(ws: string, caller: BashCaller, args: BashArgs): Promise<BashResult> {
  const h = Object.hasOwn(HANDLERS, args.action) ? HANDLERS[args.action] : undefined;
  if (!h) throw new Error(`未知の action: ${args.action}（使えるのは ${Object.keys(HANDLERS).join(", ")}）`);
  return h(ws, caller, args);
}
