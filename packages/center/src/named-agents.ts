// 名前つきの agent（docs/design/named-agents.md 第 3 章・7.1）の保存と検査。
// 0.1.111: claude・codex も普通の行（agents.json version 2）。暗黙の行は無い。
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile, access, constants as fsc } from "node:fs/promises";
import { writeFileSync, accessSync, constants as fscSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, readlinkSync, realpathSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { ModelSelectionError, resolveNewSelection, type SelectionSource } from "@agent-hand/bantou-agent-bridge/runtime";
import { atomicWriteSync } from "./atomic-file.js";
import { copyClaudeSettings, copyClaudeSettingsSync, settingsHasToken } from "./agent-home-switch.js";
import { versionAtLeast } from "./agents/codex/path.js";
import { agentDescriptors, descriptorOf, isDefaultAgent, type AgentDescriptor } from "./agents/registry.js";
import type { AgentId } from "./agents/types.js";

export { parseClaudeVersion } from "./agents/registry.js";

/** 種類 = 部品の id（記述表 agents/registry に在る物）。 */
export type AgentKind = AgentId;
// 記述表は呼んだ時に引く（この file の読み込み時には引かない。registry の読み込みの途中でこの file が読まれる循環が在る）
export function agentKinds(): readonly AgentKind[] {
  return agentDescriptors().map((d) => d.id);
}
/** 種類の名前で引く表（読まれた時に記述表を引く。無い種類は undefined）。 */
function byKind(pick: (d: AgentDescriptor) => readonly string[]): Readonly<Record<AgentKind, readonly string[]>> {
  return new Proxy({} as Record<AgentKind, readonly string[]>, {
    get: (_t, k) => {
      const d = typeof k === "string" ? descriptorOf(k) : undefined;
      return d ? pick(d) : undefined;
    },
  });
}
export const VERSION_TIMEOUT_MS = 5000;

/** 0.1.112: エージェントの色（決まった 8 色。暗い画面で見分けやすい物。値は画面が持つ）。claude の初めの色は今のアイコンの紫（indigo）。 */
export const AGENT_COLORS = ["indigo", "sky", "emerald", "lime", "amber", "orange", "rose", "fuchsia"] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];
export const isAgentColor = (c: unknown): c is AgentColor => typeof c === "string" && (AGENT_COLORS as readonly string[]).includes(c);

/** まだ使っていない色（使われている回数が最も少ない色。同じなら AGENT_COLORS の順。全部使っていれば順に回る）。 */
export function nextFreeColor(used: readonly (string | undefined)[]): AgentColor {
  let best: AgentColor = AGENT_COLORS[0];
  let bestN = Infinity;
  for (const c of AGENT_COLORS) {
    const n = used.filter((u) => u === c).length;
    if (n < bestN) { best = c; bestN = n; }
  }
  return best;
}

/** 色の無い（または不正な）行に色を足す。claude の行を先に（indigo）、ほかは file の順に、使っていない色を順に。 */
export function withColors(rows: NamedAgentRecord[]): NamedAgentRecord[] {
  const out = rows.map((r) => ({ ...r }));
  const given = (r: NamedAgentRecord) => isAgentColor(r.color);
  const used: (string | undefined)[] = out.filter(given).map((r) => r.color);
  const order = [...out.filter((r) => !given(r) && r.id === "claude"), ...out.filter((r) => !given(r) && r.id !== "claude")];
  for (const r of order) {
    // claude の行の初めの色は、今のアイコンの紫。ほかの行が先に使っていても claude は紫にする
    const c = r.id === "claude" ? "indigo" : nextFreeColor(used);
    r.color = c;
    used.push(c);
  }
  return out;
}

export interface NamedAgentRecord {
  id: string;
  name: string;
  kind: AgentKind;
  /** 指定された実行 file の path。省く = 既定の探し方。 */
  path?: string;
  createdAt: string;
  /** "terminal" = 端末と同じログイン（env を渡さない）、"own" = agent-homes/<id>/。無い（v1 の名前つきの行）は own。 */
  home?: "terminal" | "own";
  /** 最後のログインの方法（外す時の判断だけに使う）。不明は null。 */
  method?: "browser" | "token" | null;
  /** 0.1.112: 色の名前（AGENT_COLORS）。0.1.111 の center はこの key を知らないが、行の他の key と同じに書き戻しても残す。 */
  color?: AgentColor;
  /** この agent の既定のモデル（catalog の id）。無い = モデル未定（catalog が得られていない。次の起動で埋める）。任意の項目（古い版は知らないが書き戻しても残す。落ちても次の起動で埋め直す）。 */
  defaultModelId?: string;
}

/** GraphQL の古い画面の為に isDefault を残す（常に false）。 */
export interface NamedAgent extends NamedAgentRecord {
  isDefault: false;
  color: AgentColor;
  /** 0.1.112: 「新しい session の既定」の行（全体で 1 つか無し）。 */
  isNewSessionDefault: boolean;
}

interface AgentsFile {
  version: 1 | 2;
  agents: NamedAgentRecord[];
  /** 0.1.112: 新しい session の既定の行の id。無い key = まだ決めていない、null = 利用者が「無し」にした。0.1.111 の center は書き戻しで消す。 */
  defaultAgentId?: string | null;
  /** 読んだ時に在った、知らない top-level の key。書き戻しで残す（新しい版が足した key を落とさない）。 */
  extra?: Record<string, unknown>;
}

/** 知っている top-level の key。これ以外は extra として残す。 */
const KNOWN_TOP_KEYS = new Set(["version", "agents", "defaultAgentId"]);

/** createdAt の順の key。読めない・無い・壊れた値は最後（同じ中では id の昇順）。 */
function createdKey(r: NamedAgentRecord): number {
  const t = typeof r.createdAt === "string" ? Date.parse(r.createdAt) : NaN;
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
}
/** 最も古い行（createdAt、同じなら id の昇順。createdAt が無い・壊れた行は後ろ）。0 件は null。 */
export function oldestAgentId(rows: readonly NamedAgentRecord[]): string | null {
  let best: NamedAgentRecord | null = null;
  for (const r of rows) {
    if (!best) { best = r; continue; }
    const a = createdKey(r), b = createdKey(best);
    if (a < b || (a === b && r.id < best.id)) best = r;
  }
  return best?.id ?? null;
}
/**
 * 既定の行の決め: 0 件 → null。key が在る行を指す → そのまま。
 * key が無い（undefined。今の版が使っていた既定を保つ）→ id "claude" の行が在ればその行、無ければ最も古い行。
 * null・無い id・他 → 最も古い行。
 */
export function resolveDefaultId(rows: readonly NamedAgentRecord[], key: unknown): string | null {
  if (typeof key === "string" && rows.some((r) => r.id === key)) return key;
  if (key === undefined && rows.some((r) => r.id === "claude")) return "claude";
  return oldestAgentId(rows);
}
/** 行を消した後の既定（純関数）。消した行が既定でなければ今のまま。 */
export function defaultAfterRemoval(rows: readonly NamedAgentRecord[], removedId: string, current: string | null | undefined): string | null {
  const rest = rows.filter((r) => r.id !== removedId);
  return resolveDefaultId(rest, current === removedId ? null : current);
}
/** 行が 0 件なら undefined（まだ決まらない）、在れば resolveDefaultId。 */
export function effectiveDefaultId(rows: readonly NamedAgentRecord[], key: unknown): string | null | undefined {
  return rows.length === 0 ? undefined : resolveDefaultId(rows, key);
}

function parseFile(raw: string): AgentsFile {
  const j = JSON.parse(raw) as { version?: unknown; agents?: unknown; defaultAgentId?: unknown };
  const agents = withColors(parseRows(j));
  const d = effectiveDefaultId(agents, j.defaultAgentId);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(j as Record<string, unknown>)) if (!KNOWN_TOP_KEYS.has(k)) extra[k] = v;
  return { version: j.version === 2 ? 2 : 1, agents, ...(d !== undefined ? { defaultAgentId: d } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
}

/** 行の home（無い = own）。 */
export const homeOfRecord = (a: Pick<NamedAgentRecord, "home">): "terminal" | "own" => (a.home === "terminal" ? "terminal" : "own");

/** agents.json の 1 行として読める形か。claude・codex の id も捨てない。 */
function validRow(a: unknown): a is NamedAgentRecord {
  const r = a as NamedAgentRecord | null;
  return !!r && typeof r.id === "string" && typeof r.name === "string" && isKind(r.kind);
}
function parseRows(j: { agents?: unknown }): NamedAgentRecord[] {
  return Array.isArray(j.agents) ? (j.agents as unknown[]).filter(validRow).map((a) => ({ ...a })) : [];
}

export class NamedAgentError extends Error {}
/** 既定の agent を外す操作（null）は行が 0 件の時だけ。 */
export class DefaultAgentError extends NamedAgentError {
  readonly code = "default_required" as const;
}
/** defaultModelId の検証に落ちた（型付き。cause に ModelSelectionError）。 */
export class DefaultModelError extends NamedAgentError {
  readonly code: string;
  constructor(cause: ModelSelectionError) { super(cause.message); this.code = cause.code; this.cause = cause; }
}

/** 行を引いた結果。none = 行が 0 件、undecided = 決まらない、missing = agentId の行が無い。 */
export type PickResult =
  | { ok: true; row: NamedAgentRecord }
  | { ok: false; why: "none" | "undecided" | "missing"; reason: string };

export const AGENT_GONE = "そのエージェントは無い（外された）";
export const NO_AGENT_REASON = "エージェントが無い。center の設定 → エージェント で追加する";
export const AGENT_UNDECIDED_REASON = "この session のエージェントが無い。session の設定でエージェントを選び直す";

/**
 * session の記録（agentId・agent）→ 使う行（0.1.111 の唯一の引き方）。
 * agentId が在ればその行だけ。無ければ種類（agent ?? claude）と同じ id の行、無ければその種類の行が 1 件だけの時にその行、それ以外は決まらない。
 */
export function pickAgentRow(rows: readonly NamedAgentRecord[], rec: { agentId?: string | undefined; agent?: string | undefined; /** 種類の指定が無い新規（統括の道具など）: 行が 1 件ならその行 */ anyIfSingle?: boolean; /** 統括の道具: 全体設定で付けた名前（または id）で行を引く。無ければ 1 件ならその行、複数は断る（黙って claude を選ばない） */ coordinator?: { agentName?: string | undefined } } | undefined, defaultId?: string | null): PickResult {
  if (rows.length === 0) return { ok: false, why: "none", reason: NO_AGENT_REASON };
  if (rec?.coordinator) {
    const list = rows.map((x) => `${x.name}（${x.kind}）`).join("、");
    const want = rec.coordinator.agentName;
    if (want !== undefined) {
      const r = rows.find((x) => x.name === want) ?? rows.find((x) => x.id === want);
      return r ? { ok: true, row: r } : { ok: false, why: "missing", reason: `エージェント「${want}」は無い。在る名前: ${list}` };
    }
    // 0.1.112: 名前が無ければ「新しい session の既定」の行。既定が無ければ、1 件ならその行、複数は断る
    const dr = defaultId ? rows.find((x) => x.id === defaultId) : undefined;
    if (dr) return { ok: true, row: dr };
    if (rows.length === 1) return { ok: true, row: rows[0]! };
    return { ok: false, why: "undecided", reason: `どのエージェントで作るか決まらない。agent に名前を指定する。在る名前: ${list}` };
  }
  if (rec?.agentId) {
    const r = rows.find((x) => x.id === rec.agentId);
    return r ? { ok: true, row: r } : { ok: false, why: "missing", reason: AGENT_UNDECIDED_REASON };
  }
  if (rec?.anyIfSingle && rec.agent === undefined) {
    // 0.1.112: 種類も agentId も無い新規（古い画面の createSession）は、新しい session の既定の行を先に使う
    const dr = defaultId ? rows.find((x) => x.id === defaultId) : undefined;
    if (dr) return { ok: true, row: dr };
    if (rows.length === 1) return { ok: true, row: rows[0]! };
  }
  const kind = rec?.agent ?? "claude";
  const same = rows.find((x) => x.id === kind);
  if (same) return { ok: true, row: same };
  // 種類の指定も agentId も無く、行が複数で id claude の行も無い時は決めない
  if (rec?.agent === undefined && rows.length > 1) return { ok: false, why: "undecided", reason: AGENT_UNDECIDED_REASON };
  const ofKind = rows.filter((x) => x.kind === kind);
  if (ofKind.length === 1) return { ok: true, row: ofKind[0]! };
  return { ok: false, why: "undecided", reason: AGENT_UNDECIDED_REASON };
}

const NAME_RE = /^[^\s\u0000-\u001f\u007f/\\][^\u0000-\u001f\u007f/\\]{0,38}[^\s\u0000-\u001f\u007f/\\]$|^[^\s\u0000-\u001f\u007f/\\]$/u;

export function validateName(name: string): string | null {
  if (typeof name !== "string" || name.length === 0) return "名前が空";
  if ([...name].length > 40) return "名前が長すぎる（40 文字まで）";
  if (/[\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)) return "名前に使えない文字が在る（C1 の制御文字・向きを変える文字）";
  if (!NAME_RE.test(name)) return "名前に使えない文字が在る（前後の空白・制御文字・/ \\）";
  return null;
}

export function isKind(k: unknown): boolean {
  return typeof k === "string" && descriptorOf(k) !== undefined;
}

/** shell の記号・制御文字・改行・空白以外の空白類を含む path を断る（shell は元から通さないが、記号を含む path は保存しない）。半角の空白は許す。 */
export function validatePathString(p: string): string | null {
  if (typeof p !== "string" || p.length === 0) return "path が空";
  if (!isAbsolute(p)) return "path は絶対 path にする";
  if (/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(p) || /[^\S ]/u.test(p)) return "path に制御文字・改行・向きを変える文字・空白以外の空白類を含められない";
  if (/[;&|`$<>(){}*?!"'\\[\]~#]/u.test(p)) return "path に shell の記号を含められない";
  return null;
}

/**
 * 持ち主と書き込み権の検査（保存の時と起動の時）。file と親の dir の持ち主が center の user か root で、others に書き込み権が無い事。
 * group の書き込み権は断らず警告に留める（macOS の Homebrew は /opt/homebrew/bin が admin group の書き込み可の事が在る）。
 */
export function ownershipProblem(resolved: string, uid: number | undefined = process.getuid?.()): { reason: string | null; warning: string | null } {
  let warning: string | null = null;
  for (const [what, p] of [["file", resolved], ["親の dir", dirname(resolved)]] as const) {
    let st;
    try { st = statSync(p); } catch { return { reason: `path の${what}が読めない`, warning }; }
    if (uid !== undefined && st.uid !== uid && st.uid !== 0) return { reason: `path の${what}の持ち主が center の user でも root でもない`, warning };
    if (st.mode & 0o002) return { reason: `path の${what}に others の書き込み権が在る`, warning };
    if (st.mode & 0o020) warning = `path の${what}に group の書き込み権が在る`;
  }
  return { reason: null, warning };
}

/**
 * 入れた path（symlink の時は link 自体とその親の dir）と、解いた先（とその親の dir）の両方の持ち主と書き込み権の検査。
 * symlink を他の user が差し替えられる場所を断る。
 */
export function ownershipProblemFor(input: string, resolved: string, uid: number | undefined = process.getuid?.()): { reason: string | null; warning: string | null } {
  let warning: string | null = null;
  if (input !== resolved) {
    let lst;
    try { lst = lstatSync(input); } catch { return { reason: "入れた path が読めない", warning }; }
    if (lst.isSymbolicLink() && uid !== undefined && lst.uid !== uid && lst.uid !== 0) return { reason: "入れた path の symlink の持ち主が center の user でも root でもない", warning };
    let st;
    try { st = statSync(dirname(input)); } catch { return { reason: "入れた path の親の dir が読めない", warning }; }
    if (uid !== undefined && st.uid !== uid && st.uid !== 0) return { reason: "入れた path の親の dir の持ち主が center の user でも root でもない", warning };
    if (st.mode & 0o002) return { reason: "入れた path の親の dir に others の書き込み権が在る", warning };
    if (st.mode & 0o020) warning = "入れた path の親の dir に group の書き込み権が在る";
  }
  const o = ownershipProblem(resolved, uid);
  return { reason: o.reason, warning: o.warning ?? warning };
}

/** 起動の時の軽い再検査（同期。--version は走らせない）: realpath・通常の file・実行権・持ち主と書き込み権。成功なら解決した path。 */
export function checkExecutableQuick(p: string): { ok: true; resolvedPath: string } | { ok: false; reason: string } {
  const bad = validatePathString(p);
  if (bad) return { ok: false, reason: bad };
  let resolved: string;
  try { resolved = realpathSync(p); } catch { return { ok: false, reason: "path の file が無い" }; }
  try { if (!statSync(resolved).isFile()) return { ok: false, reason: "path が通常の file ではない" }; } catch { return { ok: false, reason: "path の file が無い" }; }
  try { accessSync(resolved, fscSync.X_OK); } catch { return { ok: false, reason: "path の file に実行権が無い" }; }
  const o = ownershipProblemFor(p, resolved);
  if (o.reason) return { ok: false, reason: o.reason };
  return { ok: true, resolvedPath: resolved };
}

export type ExecutableCheck =
  | { ok: true; kind: AgentKind; resolvedPath: string; version: string; warning?: string | null }
  | { ok: false; reason: string };

export interface CheckDeps {
  realpath(p: string): Promise<string>;
  isFile(p: string): Promise<boolean>;
  isExecutable(p: string): Promise<boolean>;
  /** shell を通さずに `<path> --version` を走らせ、stdout を返す。 */
  runVersion(p: string): Promise<string>;
  /** 持ち主と書き込み権の検査（無ければ検査しない。既定では ownershipProblemFor。input は入れた path）。 */
  ownership?(resolved: string, input?: string): string | null | { reason: string | null; warning: string | null };
  /** claude の最小の版（無ければ検査しない）。今の center には claude の最小の版の定数が無いので、既定（defaultCheckDeps）では検査しない。 */
  claudeMinVersion?: string;
}

export const defaultCheckDeps = (): CheckDeps => ({
  realpath: (p) => realpath(p),
  isFile: async (p) => (await stat(p)).isFile(),
  isExecutable: async (p) => { try { await access(p, fsc.X_OK); return true; } catch { return false; } },
  ownership: (p, input) => ownershipProblemFor(input ?? p, p),
  runVersion: (p) => runVersionLimited(p),
});

/** center の中の `--version` の同時数の上限と、同じ path の結果を覚える時間。 */
export const VERSION_MAX_CONCURRENT = 2;
export const VERSION_CACHE_MS = 10_000;
let versionActive = 0;
const versionWaiters: (() => void)[] = [];
const versionCache = new Map<string, { at: number; p: Promise<string> }>();
let versionSpawnCount = 0;
/** test 用: これまでに起こした `--version` の process の数と、今の同時数。 */
export function versionRunStats(): { spawned: number; active: number } { return { spawned: versionSpawnCount, active: versionActive }; }
/** test 用: 覚えを消す。 */
export function clearVersionCache(): void { versionCache.clear(); }

async function withVersionSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (versionActive >= VERSION_MAX_CONCURRENT) await new Promise<void>((r) => versionWaiters.push(r));
  versionActive++;
  try { return await fn(); } finally {
    versionActive--;
    versionWaiters.shift()?.();
  }
}

function spawnVersion(p: string): Promise<string> {
  return new Promise((res, rej) => {
    versionSpawnCount++;
    // 引数の配列・空に近い env（home を渡さない）・shell を通さない。自分の process group で起こし、timeout の時は group ごと止める（孫を残さない）
    const child = spawn(p, ["--version"], { env: { PATH: process.env.PATH ?? "" }, shell: false, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    let done = false;
    const killGroup = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* 既に居ない */ } };
    const timer = setTimeout(() => { if (!done) { done = true; killGroup(); rej(new Error("timeout")); } }, VERSION_TIMEOUT_MS);
    child.stdout?.on("data", (b: Buffer) => { if (out.length < 65536) out += String(b); });
    child.on("error", (e) => { if (!done) { done = true; clearTimeout(timer); rej(e); } });
    child.on("close", (code) => {
      clearTimeout(timer);
      // 子が終わっても group に孫が残っていれば止める
      killGroup();
      if (done) return;
      done = true;
      if (code === 0) res(out); else rej(new Error(`exit ${String(code)}`));
    });
  });
}

/** 同時数の上限（2）と、同じ path の短い覚え（10 秒）を通した `--version`。 */
export function runVersionLimited(p: string): Promise<string> {
  const now = Date.now();
  // key は解いた先の path と mtime・大きさ（先が替わったら取り直す）
  const key = fileKey(p);
  const c = versionCache.get(key);
  if (c && now - c.at < VERSION_CACHE_MS) return c.p;
  const pr = withVersionSlot(() => spawnVersion(p));
  versionCache.set(key, { at: now, p: pr });
  // 失敗した結果は覚えない
  pr.catch(() => { if (versionCache.get(key)?.p === pr) versionCache.delete(key); });
  for (const [k, v] of versionCache) if (now - v.at >= VERSION_CACHE_MS) versionCache.delete(k);
  return pr;
}

/** 解いた先の path と mtime・大きさの key（読めなければ path だけ）。 */
export function fileKey(p: string): string {
  try {
    const r = realpathSync(p);
    const st = statSync(r);
    return `${r}\0${st.mtimeMs}\0${st.size}`;
  } catch { return p; }
}

/** 7.1 の検査: 絶対 path・記号なし・realpath・通常の file・実行権・`--version` で種類と最小の版。 */
export async function checkExecutable(kind: AgentKind, p: string, deps: CheckDeps = defaultCheckDeps()): Promise<ExecutableCheck> {
  const d = typeof kind === "string" ? descriptorOf(kind) : undefined;
  if (!d) return { ok: false, reason: `種類が不明（${String(kind)}）` };
  const bad = validatePathString(p);
  if (bad) return { ok: false, reason: bad };
  let resolved: string;
  try { resolved = await deps.realpath(p); } catch { return { ok: false, reason: "path の file が無い" }; }
  try { if (!(await deps.isFile(resolved))) return { ok: false, reason: "path が通常の file ではない" }; } catch { return { ok: false, reason: "path の file が無い" }; }
  if (!(await deps.isExecutable(resolved))) return { ok: false, reason: "path の file に実行権が無い" };
  const ownR = deps.ownership?.(resolved, p) ?? null;
  const own = typeof ownR === "object" && ownR !== null ? ownR.reason : ownR;
  const warning = typeof ownR === "object" && ownR !== null ? ownR.warning : null;
  if (own) return { ok: false, reason: own };
  let v: string;
  if (d.version.read) {
    // `--version` を持たない実行 file（JAI の橋）は、部品が自分で版を読む
    let r: { ok: true; version: string } | { ok: false; reason: string };
    try { r = await d.version.read(resolved); } catch { return { ok: false, reason: `${kind} の実行 file を確かめられない` }; }
    if (!r.ok) return { ok: false, reason: r.reason };
    v = r.version;
  } else {
    let out: string;
    try { out = await deps.runVersion(resolved); } catch { return { ok: false, reason: "--version が失敗した" }; }
    const parsed = d.version.parse(out);
    if (!parsed) return { ok: false, reason: `${kind} の実行 file ではない（--version に ${d.version.marker} が無い）` };
    v = parsed;
  }
  // 最小の版: 部品が決めた物。決めていない既定の部品（claude）は、呼ぶ側の指定（claudeMinVersion）が在る時だけ
  const min = d.version.min ?? (isDefaultAgent(kind) ? deps.claudeMinVersion : undefined);
  if (min && !versionAtLeast(v, min)) return { ok: false, reason: `${kind} の版が古い（${v}。${min} 以上が要る）` };
  return { ok: true, kind, resolvedPath: resolved, version: v, ...(warning ? { warning } : {}) };
}

/** agent-delete-handover との間口（循環 import を避ける為の型）。 */
export interface HandoverPort {
  /** 止まった削除の続きと session の記録の読み込みが済むまで待つ（その間は agents.json を書き換えない。続きの書き込みと重ねない・続きの移し先を途中で替えない）。 */
  ready?(): Promise<void>;
  estimate(id: string): Promise<import("./agent-delete-handover.js").Estimate>;
  remove(id: string, expected?: never): Promise<unknown>;
  /** 途中で止まっている・もう外した定義か（もう一度押された削除は、一覧に無くても続きを終えて成功を返す）。 */
  removing?(id: string): boolean;
  /** 追加の直後: 削除で未割当になった session だけを新しい定義へ移す（起動・送信はしない）。 */
  assignUnassigned?(id: string): Promise<unknown>;
}
export const OWN_HOME_MARK = ".bantou-own-login";
const writeOwnMark = (d: string): void => { try { writeFileSync(join(d, OWN_HOME_MARK), "", { flag: "wx", mode: 0o600 }); } catch { /* 在る・書けない = 付けない（消さない側） */ } };

/** 画面が確認で見せた見積りの要点（移行先・モデル・未割当か・数）。 */
export interface RemoveView { targetAgentId: string | null; targetModelId: string | null; willBeUnassigned: boolean; movingCount: number; deferredCount: number }
/** 1 回の削除の結果（共有の値を使わない）。stale = 見せた見積りと違うので実行しなかった（新しい見積り）。 */
export type RemoveReport = { stale: import("./agent-delete-handover.js").Estimate } | { result: import("./agent-delete-handover.js").RemoveResult };
export interface NamedAgentStoreOpts {
  /** center の設定 dir（agents.json と agent-homes/ を置く）。 */
  dir: string;
  check?: (kind: AgentKind, p: string) => Promise<ExecutableCheck>;
  /** 使っている session の数（削除を断る判定）。 */
  sessionsUsing?: (id: string) => string[];
  now?: () => Date;
  newId?: () => string;
  /** 既定の置き場（共通物の symlink の先）。省く = center の env（CLAUDE_CONFIG_DIR / CODEX_HOME）、無ければ ~/.claude・~/.codex。 */
  defaultHomes?: Partial<Record<AgentKind, string>>;
  /** 置き場を消す前に呼ぶ（L7: 置き場の env で logout）。失敗しても外す処理は続ける。 */
  beforeRemoveHome?: (agent: NamedAgentRecord, home: string) => Promise<void>;
  log?: (msg: string) => void;
  /** 削除の引き継ぎ（agent-delete-handover）。在れば remove は「使う session が在れば断る」でなくこの手順を通る。 */
  handover?: HandoverPort;
  /** 種類（plugin id）の model catalog。渡された時だけ defaultModelId を必須にして検証する（resolveNewSelection）。 */
  catalogOf?: (kind: AgentKind) => SelectionSource | null | undefined;
}

/** 置き場に既定の置き場への symlink を張る共通物（設計 L5。決まった名前だけ）。 */
export const SHARED_ENTRIES: Readonly<Record<AgentKind, readonly string[]>> = byKind((d) => d.shared.entries);

/**
 * 前の版が共通物として張っていた物（M1・M2: settings.json・config.toml は agent ごとにした）。
 * 置き場に在るのが symlink の時だけ link を外す（先の実体は消さない。置き場の実体には触らない）。
 */
export const FORMER_SHARED_ENTRIES: Readonly<Record<AgentKind, readonly string[]>> = byKind((d) => d.shared.former);

/** 名前つきの agent の数の上限（M3）。 */
export const MAX_NAMED_AGENTS = 50;
export const TOO_MANY_AGENTS_REFUSAL = `名前つきの agent は ${MAX_NAMED_AGENTS} 個までしか作れない。使わない agent を外してから作る`;

/** 行の id の形（置き場の操作をしてよい id）。claude・codex は移行した行の id としてだけ予約。 */
export const AGENT_ID_RE = /^(?:a-[0-9a-z]+|claude|codex)$/;

/** 既定の置き場（center の env から。今の起動と同じ決め方）。 */
export function defaultHomeOf(kind: AgentKind, env: NodeJS.ProcessEnv = process.env): string {
  const d = descriptorOf(kind);
  if (!d) throw new NamedAgentError(`種類が不明（${String(kind)}）`);
  return d.home.defaultDir(env);
}

/**
 * `at`（symlink）が既定の置き場の `name` を指すか。先を絶対にし末尾の `/` を除いた文字の比べ（既定の置き場そのままと、
 * その realpath の下の両方。先が無い壊れた link も外せる）と、両方が在れば realpath の比べ（W77 L-c）
 */
function isFormerLink(at: string, defaultHome: string, name: string): boolean {
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  const dest = trim(resolve(dirname(at), readlinkSync(at)));
  const expected = join(defaultHome, name);
  if (dest === trim(resolve(expected))) return true;
  try { if (dest === trim(resolve(realpathSync(defaultHome), name))) return true; } catch { /* 既定の置き場が無い */ }
  try { return realpathSync(at) === realpathSync(expected); } catch { return false; }
}

/**
 * 置き場に共通物の symlink を張る（足りない物を足す。起動のたびに呼ぶ）。
 * - 既定の側に無い物は張らない（張ってあった壊れた link はそのまま張り直さない）
 * - 置き場に同じ名前の実体（file・dir）が在れば、消さず・上書きせず log に 1 行
 * - 正しい symlink は何もしない。別の所を指す symlink は張り直す
 */
export function linkSharedEntries(kind: AgentKind, home: string, defaultHome: string, log: (m: string) => void = () => undefined): void {
  if (!defaultHome || defaultHome === home) return;
  // 前の版の link を外す（M1・M2）。前の版の bantou が張った物（既定の置き場の同じ名前を指す symlink）の時だけ。
  // 利用者が自分で張った別の先の symlink と実体には触れない（W74 L1）
  for (const name of FORMER_SHARED_ENTRIES[kind] ?? []) {
    const at = join(home, name);
    try {
      if (lstatSync(at).isSymbolicLink() && isFormerLink(at, defaultHome, name)) unlinkSync(at);
    } catch { /* 無い・外せない時は何もしない */ }
  }
  // 輪の検査（L5）: 既定の置き場が置き場そのもの・置き場の下・agent-homes の下に在る時は張らない
  let realDefault: string;
  let realHome: string;
  try { realDefault = realpathSync(defaultHome); } catch { return; }
  try { realHome = realpathSync(home); } catch { realHome = home; }
  const realRoot = dirname(realHome);
  const underRoot = basename(realRoot) === "agent-homes" && (realDefault === realRoot || realDefault.startsWith(realRoot + sep));
  if (realDefault === realHome || realDefault.startsWith(realHome + sep) || underRoot) {
    log(`既定の置き場 ${defaultHome} が名前つきの agent の置き場の下に在るので共通物の symlink を張らない`);
    return;
  }
  for (const name of SHARED_ENTRIES[kind] ?? []) {
    const target = join(defaultHome, name);
    if (!existsSync(target)) continue;
    const at = join(home, name);
    let lst;
    try { lst = lstatSync(at); } catch { lst = null; }
    if (lst) {
      if (!lst.isSymbolicLink()) { log(`置き場 ${home} に ${name} の実体が在るので共通物の symlink を張らない`); continue; }
      let cur: string | null = null;
      try { cur = readlinkSync(at); } catch { cur = null; }
      if (cur === target) continue;
      try { unlinkSync(at); } catch { log(`置き場 ${home} の ${name} の symlink を張り直せない`); continue; }
    }
    try { symlinkSync(target, at); } catch (e) { log(`置き場 ${home} に ${name} の symlink を張れない: ${(e as Error).message}`); }
  }
}

export interface NamedAgentStore {
  list(): Promise<NamedAgent[]>;
  get(id: string): Promise<NamedAgent | null>;
  create(input: { name: string; kind: string; path?: string | null; color?: string | null; defaultModelId?: string | null }): Promise<NamedAgent>;
  update(id: string, input: { name?: string | null; path?: string | null; clearPath?: boolean | null; color?: string | null; defaultModelId?: string | null }): Promise<NamedAgent>;
  /** confirmed = 見積り（移す・保留の数）を確かめた印。無い時は、使う session が在れば今までどおり断る。 */
  remove(id: string, opts?: { confirmed?: boolean; expected?: unknown; view?: RemoveView; report?: (r: RemoveReport) => void }): Promise<boolean>;
  /** 削除の結果の詳細（handover を通った時だけ）。 */
  lastRemoveResult?(): unknown;
  /** agent ごとの置き場（既定の agent は null = 今の home のまま）。dir を 0700 で作る。 */
  ensureHome(id: string): Promise<string | null>;
  /** 起動の時: 行の無い空の置き場（ログインの途中で落ちて残った物）だけを消す。中に何か在る物・行の在る物は消さない。 */
  sweepEmptyHomes(): void;
  /** terminal の行でも置き場の dir を 0700 で作る（引き継いだ行のログインの試み用。行は替えない）。created = この呼びで作った（前から無かった）。 */
  prepareHome(id: string): Promise<{ dir: string; created: boolean }>;
  /** 行の home・method を書く（ログインの成功の時。一時 file → rename）。 */
  setLogin(id: string, patch: { home?: "terminal" | "own"; method?: "browser" | "token" | null }): Promise<NamedAgent>;
  /** その種類の端末側の置き場（読むだけ）。 */
  defaultHomeFor(kind: AgentKind): string;
  /**
   * 起動の差分（同期。session の起動の組み立てから呼ぶ）。既定の agent・無い id は null（= 今と同じ起動）。
   * 名前つきの agent は executable（path の指定が在る時だけ）と置き場の env（CLAUDE_CONFIG_DIR / CODEX_HOME）を返し、置き場の dir を 0700 で作る。
   */
  launchFor(id: string): { kind: AgentKind; executable?: string; env: Record<string, string> } | { error: string } | null;
  /** 0.1.112: 新しい session の既定の行の id（無し = null）。 */
  defaultId(): Promise<string | null>;
  /** 0.1.112: 既定の行を決める（null = 無し）。行が無ければ断る。変わった id（前と後）を返す。 */
  setDefault(id: string | null): Promise<{ before: string | null; after: string | null }>;
  /** 同期の版の get（無い・壊れた file は既定の 2 つだけ）。 */
  getSync(id: string): NamedAgent | null;
  /** session の記録から使う行を引く（pickAgentRow。file が読めない時は none 扱いでなく undecided）。 */
  pickFor(rec: { agentId?: string | undefined; agent?: string | undefined; anyIfSingle?: boolean } | undefined): PickResult;
  /**
   * 実行 file の版（`--version`）。path ごとに覚えておき、path が変わった時と refresh の時だけ取り直す。
   * path の無い agent（既定の探し方）は null と理由（版は agents query の解決結果を見る）。
   */
  versionOf(a: NamedAgent, refresh?: boolean): Promise<{ version: string | null; versionReason: string | null; warning?: string | null }>;
}

/** 外した既定の行（claude・codex）の id の記録。agents.json と別の file（0.1.110 は読まない）。 */
export const REMOVED_DEFAULTS_FILE = "agents-removed.json";
export function readRemovedDefaults(dir: string): string[] {
  try {
    const j = JSON.parse(readFileSync(join(dir, REMOVED_DEFAULTS_FILE), "utf8")) as { removed?: unknown };
    return Array.isArray(j.removed) ? j.removed.filter((x): x is string => x === "claude" || x === "codex") : [];
  } catch { return []; }
}
async function recordRemovedDefault(dir: string, id: string): Promise<void> {
  const cur = readRemovedDefaults(dir);
  if (cur.includes(id)) return;
  await mkdir(dir, { recursive: true });
  const f = join(dir, REMOVED_DEFAULTS_FILE);
  const tmp = `${f}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify({ removed: [...cur, id] }) + "\n", { mode: 0o600 });
  await rename(tmp, f);
}

export function createNamedAgentStore(opts: NamedAgentStoreOpts): NamedAgentStore {
  const file = join(opts.dir, "agents.json");
  const check = opts.check ?? ((k, p) => checkExecutable(k, p));
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => `a-${randomBytes(3).toString("hex")}`);
  const using = opts.sessionsUsing ?? (() => []);
  const log = opts.log ?? (() => undefined);
  const homeFor = (k: AgentKind): string => opts.defaultHomes?.[k] ?? defaultHomeOf(k);
  // 版の覚え（kind と path ごと。path が変われば別の key になるので取り直しになる）
  const versions = new Map<string, Promise<{ version: string | null; versionReason: string | null; warning?: string | null }>>();

  async function load(): Promise<AgentsFile> {
    let raw: string;
    try { raw = await readFile(file, "utf8"); } catch { return { version: 1, agents: [] }; }
    try { return parseFile(raw); } catch { throw new NamedAgentError("agents.json が壊れている（JSON として読めない）"); }
  }
  /** 起動用: 壊れた file は理由つきで投げる（無い file は空）。 */
  function loadStrictSync(): AgentsFile {
    let raw: string;
    try { raw = readFileSync(file, "utf8"); } catch { return { version: 1, agents: [] }; }
    try { return parseFile(raw); } catch { throw new NamedAgentError("agents.json が壊れている（JSON として読めない）"); }
  }
  function loadSync(): AgentsFile {
    let raw: string;
    try { raw = readFileSync(file, "utf8"); } catch { return { version: 1, agents: [] }; }
    try { return parseFile(raw); } catch { return { version: 1, agents: [] }; }
  }
  // 読む → 検査 → 書くを 1 つずつ行う直列の列（同時の create・update・remove で記録が消えないように）
  let lastRemove: unknown = null;
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const r = chain.then(fn, fn);
    chain = r.catch(() => undefined);
    return r;
  }
  /** 書き換える操作の前（center の起動の途中なら、続きと読み込みが済むのを待つ。上限を過ぎたら、何も変えずに理由つきで断る）。 */
  const ready = async (): Promise<void> => { await opts.handover?.ready?.(); };
  async function save(f: AgentsFile): Promise<void> {
    const { extra, ...known } = f;
    atomicWriteSync(file, JSON.stringify({ ...(extra ?? {}), ...known }, null, 2) + "\n");
  }
  /** defaultModelId の検証（catalogOf が在る時だけ。legacy・未知・別の plugin・空・catalog 無しは断る）。 */
  function checkModel(kind: AgentKind, id: string | null | undefined): string | undefined {
    if (!opts.catalogOf) return id ?? undefined;
    try { resolveNewSelection(opts.catalogOf(kind) ?? null, kind, id); } catch (e) {
      if (e instanceof ModelSelectionError) throw new DefaultModelError(e);
      throw e;
    }
    return id!;
  }
  const view = (f: AgentsFile, a: NamedAgentRecord): NamedAgent => ({ ...a, color: isAgentColor(a.color) ? a.color : "indigo", isDefault: false as const, isNewSessionDefault: f.defaultAgentId === a.id });
  function all(f: AgentsFile): NamedAgent[] {
    // 既定の agent の path の上書き（defaults）は起動に効かないので、file に在っても無視する（一覧にも出さない）
    return f.agents.map((a) => view(f, a));
  }
  async function checkPath(kind: AgentKind, p: string): Promise<string> {
    const r = await check(kind, p);
    if (!r.ok) throw new NamedAgentError(r.reason);
    // 保存するのは利用者が入れた path（realpath は検査と起動のたびに解き直す。自動更新で版の dir が替わっても動く）
    return p;
  }

  return {
    async list() { return all(await load()); },
    async get(id) { return all(await load()).find((a) => a.id === id) ?? null; },
    async create(input) {
      if (!isKind(input.kind)) throw new NamedAgentError(`種類が不明（${String(input.kind)}）`);
      const kind = input.kind;
      await ready();
      const bad = validateName(input.name);
      if (bad) throw new NamedAgentError(bad);
      const pre = await load();
      if (pre.agents.length >= MAX_NAMED_AGENTS) throw new NamedAgentError(TOO_MANY_AGENTS_REFUSAL);
      if (all(pre).some((a) => a.name === input.name)) throw new NamedAgentError(`名前「${input.name}」は使われている`);
      // 検査（--version）は列の外で先に済ませ、列の中で読み直して重複を確かめてから書く。保存するのは利用者が入れた path
      const p = input.path ? await checkPath(kind, input.path) : undefined;
      const modelId = checkModel(kind, input.defaultModelId);
      return serial(async () => {
      const f = await load();
      if (f.agents.length >= MAX_NAMED_AGENTS) throw new NamedAgentError(TOO_MANY_AGENTS_REFUSAL);
      if (all(f).some((a) => a.name === input.name)) throw new NamedAgentError(`名前「${input.name}」は使われている`);
      let id = newId();
      while (all(f).some((a) => a.id === id)) id = newId();
      // 色: 指定が在ればそれ、無ければまだ使っていない色（全部使っていれば順に回る）
      if (input.color != null && !isAgentColor(input.color)) throw new NamedAgentError(`色が不明（${String(input.color)}）`);
      const color: AgentColor = input.color != null ? (input.color as AgentColor) : id === "claude" ? "indigo" : nextFreeColor(f.agents.map((a) => a.color));
      const rec: NamedAgentRecord = { id, name: input.name, kind, ...(p ? { path: p } : {}), createdAt: now().toISOString(), home: "own", method: null, color, ...(modelId ? { defaultModelId: modelId } : {}) };
      f.agents.push(rec);
      // 最初の 1 件は自動で既定。複数の時は今の既定を保つ（無効なら最も古い行）
      f.defaultAgentId = resolveDefaultId(f.agents, f.defaultAgentId);
      await save({ ...f, version: 2 });
      // 追加の直後: 削除で未割当になった session だけを新しい定義へ（失敗しても追加は成功）
      if (opts.handover?.assignUnassigned) await opts.handover.assignUnassigned(rec.id).catch((e) => log(`未割当の再割り当てに失敗: ${(e as Error).message}`));
      return view(f, rec);
      });
    },
    async update(id, input) {
      await ready();
      const first = all(await load()).find((a) => a.id === id);
      if (!first) throw new NamedAgentError(AGENT_GONE);
      if (input.color != null && !isAgentColor(input.color)) throw new NamedAgentError(`色が不明（${String(input.color)}）`);
      const p = input.path ? await checkPath(first.kind, input.path) : undefined;
      // 項目が無い（未指定）時は検証せず今の id を残す（catalog に無くても名前・path・色は変えられる）。項目が在る時だけ検証する
      const modelId = input.defaultModelId != null ? checkModel(first.kind, input.defaultModelId) : undefined;
      return serial(async () => {
        const f = await load();
        const i = f.agents.findIndex((a) => a.id === id);
        if (i < 0) throw new NamedAgentError(AGENT_GONE);
        const cur = f.agents[i]!;
        if (input.name != null && input.name !== cur.name) {
          const bad = validateName(input.name);
          if (bad) throw new NamedAgentError(bad);
          if (all(f).some((a) => a.name === input.name)) throw new NamedAgentError(`名前「${input.name}」は使われている`);
        }
        const nextPath = input.clearPath ? undefined : (p || cur.path);
        const rec: NamedAgentRecord = { ...cur, name: input.name ?? cur.name, ...(nextPath ? { path: nextPath } : {}), ...(input.color != null ? { color: input.color as AgentColor } : {}), ...(modelId ? { defaultModelId: modelId } : {}) };
        if (!nextPath) delete rec.path;
        f.agents[i] = rec;
        await save(f);
        return view(f, rec);
      });
    },
    async remove(id, ropts) {
      await ready();
      return serial(async () => {
        const f = await load();
        const i = f.agents.findIndex((a) => a.id === id);
        if (i < 0) {
          if (!opts.handover?.removing?.(id)) throw new NamedAgentError(AGENT_GONE);
          lastRemove = await opts.handover.remove(id);
          ropts?.report?.({ result: lastRemove as never });
          return true;
        }
        if (opts.handover) {
          if (ropts?.view) {
            // 列の中で取り直した見積りと、画面が見せた要点を比べる（移行先・モデル・未割当かが違えば実行しない）
            const cur = await opts.handover.estimate(id);
            const v = ropts.view;
            if (cur.newDefaultId !== v.targetAgentId || cur.newDefaultModelId !== v.targetModelId || cur.willBeUnassigned !== v.willBeUnassigned) { ropts.report?.({ stale: cur }); return false; }
          } else if (!ropts?.confirmed) {
            const est = await opts.handover.estimate(id);
            if (est.movingCount + est.deferredCount > 0) throw new NamedAgentError(`この agent を使う session が在る: ${using(id).join(", ")}`);
          }
          const done = (await opts.handover.remove(id, ropts?.expected as never)) as import("./agent-delete-handover.js").RemoveResult | undefined;
          if (done?.removed === false) { ropts?.report?.({ stale: done.estimate }); return false; }
          lastRemove = done;
          ropts?.report?.({ result: lastRemove as never });
          return true;
        }
        // 使う session の判定は書く直前（列の中）で行う。session の作成は launchFor・getSync で file を読み直すので、外した後に作られた session は「見つからない」で止まる
        const s = using(id);
        if (s.length > 0) throw new NamedAgentError(`この agent を使う session が在る: ${s.join(", ")}`);
        const rec = f.agents[i]!;
        f.agents.splice(i, 1);
        // 既定の行を外したら、残りの最も古い行が既定（0 件なら null）
        f.defaultAgentId = defaultAfterRemoval(f.agents.concat(rec), id, f.defaultAgentId);
        // 外した claude・codex の id は、0.1.110 が読まない別の file に残す（0.1.110 に戻して agent を足した後の移行で、外した行を足し直さない為）
        if (id === "claude" || id === "codex") await recordRemovedDefault(opts.dir, id);
        await save(f);
        // terminal の行は何も流さない・消さない（端末側の file・keychain に触らない。外すのは行だけ）
        if (homeOfRecord(rec) === "terminal") return true;
        // id の形が合わない記録（L4）は、記録だけ外して置き場の logout・rm を流さない
        if (!AGENT_ID_RE.test(id)) { log(`agent の id が不正（${id}）なので置き場の logout と削除をしない`); return true; }
        const home = join(opts.dir, "agent-homes", id);
        // 置き場の env で logout（L7。置き場が在る時だけ。失敗しても外す）
        // method が token か、置き場の settings.json に貼り付けの token が在る時は logout を流さない（token が無効になり得る）
        const pasted = rec.method === "token" || settingsHasToken(home);
        if (opts.beforeRemoveHome && !pasted && existsSync(home)) await opts.beforeRemoveHome(rec, home).catch(() => undefined);
        // 置き場を消す（symlink は辿らない: rm は link 自体を消す）
        await rm(home, { recursive: true, force: true }).catch(() => undefined);
        return true;
      });
    },
    lastRemoveResult() { return lastRemove; },
    sweepEmptyHomes() {
      try {
        const root = join(opts.dir, "agent-homes");
        const ids = new Set(loadSync().agents.map((x) => x.id));
        for (const n of readdirSync(root)) {
          if (ids.has(n)) continue;
          const d = join(root, n);
          try { if (lstatSync(d).isDirectory()) rmdirSync(d); } catch { /* 空でない・消せない = 残す */ }
        }
      } catch { /* 無い */ }
    },
    async ensureHome(id) {
      if (!AGENT_ID_RE.test(id)) throw new NamedAgentError(`エージェントの指定が不正`);
      const cur = loadSync().agents.find((x) => x.id === id);
      // terminal の行は置き場を持たない（env を渡さない = 端末の ~/.claude・~/.codex）
      if (cur && homeOfRecord(cur) === "terminal") return null;
      const root = join(opts.dir, "agent-homes");
      await mkdir(root, { recursive: true, mode: 0o700 });
      const d = join(root, id);
      const fresh = isFreshDir(d);
      const existed = existsSync(d);
      await mkdir(d, { recursive: true, mode: 0o700 });
      if (!existed) writeOwnMark(d);
      // 新しい claude の行の置き場は、端末の settings.json の写し（認証に関わる key を除く。在る物は上書きしない）で始める
      if (fresh && cur?.kind === "claude") await copyClaudeSettings(homeFor("claude"), d);
      if (cur) linkSharedEntries(cur.kind, d, homeFor(cur.kind), log);
      return d;
    },
    async prepareHome(id) {
      if (!AGENT_ID_RE.test(id)) throw new NamedAgentError(`エージェントの指定が不正`);
      const cur = loadSync().agents.find((x) => x.id === id);
      if (!cur) throw new NamedAgentError(AGENT_GONE);
      const root = join(opts.dir, "agent-homes");
      await mkdir(root, { recursive: true, mode: 0o700 });
      const d = join(root, id);
      let created = false;
      try { lstatSync(d); } catch { created = true; }
      await mkdir(d, { recursive: true, mode: 0o700 });
      if (created) writeOwnMark(d);
      linkSharedEntries(cur.kind, d, homeFor(cur.kind), log);
      return { dir: d, created };
    },
    async setLogin(id, patch) {
      await ready();
      return serial(async () => {
        const f = await load();
        const i = f.agents.findIndex((a) => a.id === id);
        if (i < 0) throw new NamedAgentError(AGENT_GONE);
        const rec: NamedAgentRecord = { ...f.agents[i]!, ...(patch.home ? { home: patch.home } : {}), ...("method" in patch ? { method: patch.method ?? null } : {}) };
        f.agents[i] = rec;
        await save({ ...f, version: 2 });
        return view(f, rec);
      });
    },
    async defaultId() { return (await load()).defaultAgentId ?? null; },
    async setDefault(id) {
      await ready();
      return serial(async () => {
        const f = await load();
        if (id === null && f.agents.length > 0) throw new DefaultAgentError("既定の agent は外せない（行が在る間は 1 つ要る）");
        if (id !== null && !f.agents.some((a) => a.id === id)) throw new NamedAgentError(AGENT_GONE);
        const before = f.defaultAgentId ?? null;
        f.defaultAgentId = id;
        await save({ ...f, version: 2 });
        return { before, after: id };
      });
    },
    defaultHomeFor: (k) => homeFor(k),
    async versionOf(a, refresh) {
      if (!a.path) return { version: null, versionReason: "既定の探し方の実行 file（版はここでは取らない）" };
      // key は kind・入れた path・解いた先の path と mtime・大きさ（symlink の先が替わったら取り直す）
      const key = `${a.kind}\0${a.path}\0${fileKey(a.path)}`;
      let p = versions.get(key);
      if (!p || refresh) {
        const pr = check(a.kind, a.path).then((r) => (r.ok ? { version: r.version, versionReason: null, warning: r.warning ?? null } : { version: null, versionReason: r.reason, warning: null }));
        p = pr;
        versions.set(key, pr);
        // 失敗した結果は覚えない
        void pr.then((r) => { if (r.version === null && versions.get(key) === pr) versions.delete(key); });
      }
      return p;
    },
    getSync(id) {
      return all(loadSync()).find((a) => a.id === id) ?? null;
    },
    pickFor(rec) {
      try { const f = loadStrictSync(); return pickAgentRow(f.agents, rec, f.defaultAgentId ?? null); } catch (e) { return { ok: false, why: "undecided", reason: `${(e as Error).message}。session の設定でエージェントを選び直す` }; }
    },
    launchFor(id) {
      const missing = { error: `${AGENT_GONE}。session の設定でエージェントを選び直す` };
      if (!AGENT_ID_RE.test(id)) return missing;
      let a: NamedAgentRecord | undefined;
      try { a = loadStrictSync().agents.find((x) => x.id === id); } catch (e) { return { error: `${(e as Error).message}。session の設定でエージェントを選び直す` }; }
      if (!a) return missing;
      // terminal の行で path が無い = 今の既定の起動のまま（env も実行 file も渡さない）
      if (homeOfRecord(a) === "terminal" && !a.path) return null;
      // 起動の直前の軽い再検査（--version は走らせない）。実行するのは検査で解決した path
      let executable: string | undefined;
      if (a.path) {
        const q = checkExecutableQuick(a.path);
        if (!q.ok) return { error: `agent「${a.name}」の実行 file を使えない: ${q.reason}` };
        executable = q.resolvedPath;
      }
      // terminal の行で path だけ在る: 実行 file だけ渡し、env は渡さない（端末のログイン）
      if (homeOfRecord(a) === "terminal") return { kind: a.kind, ...(executable ? { executable } : {}), env: {} };
      const root = join(opts.dir, "agent-homes");
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const d = join(root, id);
      const fresh = isFreshDir(d);
      mkdirSync(d, { recursive: true, mode: 0o700 });
      if (fresh && a.kind === "claude") copyClaudeSettingsSync(homeFor("claude"), d);
      linkSharedEntries(a.kind, d, homeFor(a.kind), log);
      const envName = homeEnvName(a.kind);
      return { kind: a.kind, ...(executable ? { executable } : {}), env: envName ? { [envName]: d } : {} };
    },
  };
}

/** 置き場が無い・空（作った所で center が落ちた物）なら、新しい置き場として始める。 */
function isFreshDir(d: string): boolean {
  if (!existsSync(d)) return true;
  try { return readdirSync(d).length === 0; } catch { return false; }
}

/** home の env の名前（種類ごと）。 */
export function homeEnvName(kind: AgentKind): string | null {
  return descriptorOf(kind)?.home.envName ?? null;
}
