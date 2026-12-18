// 引き継いだ行（home: terminal）のログインの置き場への切り替えの部品（docs/design/named-agents.md A.8・A.9）。
// 端末側（~/.claude・~/.codex・keychain）は読むだけ。書くのは置き場（agent-homes/<id>/）の中だけ。
// token の値は log・error に出さない（この file の例外の文は固定の語だけ）。
import { randomBytes } from "node:crypto";
import { constants as fsc, copyFile, cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, statfs, writeFile } from "node:fs/promises";
import { existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { log } from "./log.js";
import { sanitizeCodexConfig } from "./codex-config-sanitize.js";
export { sanitizeCodexConfig };

/** 置き場の「試みの途中」の印。center が落ちて残った置き場の片付けに使う（成功で消す）。 */
export const SWITCHING_MARK = ".bantou-switching";
/** 置き場の「own のログイン」の印（agents-migrate が復元に使う）。 */
export const OWN_MARK = ".bantou-own-login";
export const OAUTH_TOKEN_KEY = "CLAUDE_CODE_OAUTH_TOKEN";

const DROP_TOP = new Set(["apiKeyHelper", "forceLoginMethod", "forceLoginOrgUUID", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh"]);
const DROP_ENV_RE = /^(?:ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CODE_USE_|AWS_|GOOGLE_|VERTEX_)/;

/** 認証に関わる key を除いた settings（除いた後に残る物は変えない）。object でなければ null。 */
export function sanitizeClaudeSettings(j: unknown): Record<string, unknown> | null {
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(j as Record<string, unknown>)) {
    if (DROP_TOP.has(k)) continue;
    if (k === "env" && v && typeof v === "object" && !Array.isArray(v)) {
      const env: Record<string, unknown> = {};
      for (const [ek, ev] of Object.entries(v as Record<string, unknown>)) if (!DROP_ENV_RE.test(ek)) env[ek] = ev;
      out[k] = env;
      continue;
    }
    out[k] = v;
  }
  return out;
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  try { await rename(tmp, path); } catch (e) { await rm(tmp, { force: true }).catch(() => undefined); throw e; }
}

/**
 * 端末の settings.json を、認証に関わる key を除いて置き場へ写す（1 回だけ。在る settings.json は上書きしない）。
 * file が無い・壊れている・symlink でも落ちない。写したら true。
 */
export async function copyClaudeSettings(srcHome: string, dstHome: string): Promise<boolean> {
  try {
    const dst = join(dstHome, "settings.json");
    // 在る（壊れた symlink も含む）なら触らない
    try { await lstat(dst); return false; } catch { /* 無い */ }
    let text: string;
    try { text = await readFile(join(srcHome, "settings.json"), "utf8"); } catch { return false; }
    let j: unknown;
    try { j = JSON.parse(text); } catch { return false; }
    const clean = sanitizeClaudeSettings(j);
    if (!clean) return false;
    await mkdir(dstHome, { recursive: true, mode: 0o700 });
    // 在る物を上書きしない: link で作る代わりに、無い事を確かめた直後に rename（競合は後勝ちを避け、在れば捨てる）
    const tmp = `${dst}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(clean, null, 2) + "\n", { mode: 0o600 });
    try { await lstat(dst); await rm(tmp, { force: true }); return false; } catch { /* 無い */ }
    await rename(tmp, dst);
    return true;
  } catch { return false; }
}

/** copyClaudeSettings の同期版（launchFor が同期なので）。同じ規則。 */
export function copyClaudeSettingsSync(srcHome: string, dstHome: string): boolean {
  try {
    const dst = join(dstHome, "settings.json");
    try { lstatSync(dst); return false; } catch { /* 無い */ }
    let j: unknown;
    try { j = JSON.parse(readFileSync(join(srcHome, "settings.json"), "utf8")); } catch { return false; }
    const clean = sanitizeClaudeSettings(j);
    if (!clean) return false;
    mkdirSync(dstHome, { recursive: true, mode: 0o700 });
    const tmp = `${dst}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(clean, null, 2) + "\n", { mode: 0o600 });
    try { lstatSync(dst); unlinkSync(tmp); return false; } catch { /* 無い */ }
    renameSync(tmp, dst);
    return true;
  } catch { return false; }
}

/** 置き場の settings.json の env に貼り付けの token が在るか。 */
export function settingsHasToken(home: string): boolean {
  try {
    const j = JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { env?: Record<string, unknown> } | null;
    return !!j && typeof j === "object" && !!j.env && typeof j.env === "object" && Object.prototype.hasOwnProperty.call(j.env, OAUTH_TOKEN_KEY);
  } catch { return false; }
}

const TOKEN_BACKUP = "settings.json.bantou-token-backup";

/**
 * 置き場の settings.json から貼り付けの token の key だけを外して書く。外した時は元の内容を返す。
 * 外す前の内容は、同じ置き場の別の file（0600・一時 file → rename）に退避する。成功（discardTokenBackup）か書き戻し（restoreSettings）で消す。
 * center が途中で落ちても、起動の時に recoverTokenBackup が token の key だけを戻す。
 * 無い・読めない・token が無い時は null。
 */
export async function stripOauthToken(home: string): Promise<string | null> {
  const f = join(home, "settings.json");
  let original: string;
  try { original = await readFile(f, "utf8"); } catch { return null; }
  let j: { env?: Record<string, unknown> } | null;
  try { j = JSON.parse(original) as typeof j; } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j) || !j.env || typeof j.env !== "object" || !Object.prototype.hasOwnProperty.call(j.env, OAUTH_TOKEN_KEY)) return null;
  await writeAtomic(join(home, TOKEN_BACKUP), original);
  const env = { ...j.env };
  delete env[OAUTH_TOKEN_KEY];
  await writeAtomic(f, JSON.stringify({ ...j, env }, null, 2) + "\n");
  return original;
}

/** 退避した内容の token の key だけを、今の settings.json に戻す（その後の変更は失わない）。戻したら退避を消す。 */
async function putTokenBack(home: string, original: string): Promise<void> {
  const f = join(home, "settings.json");
  let orig = null as { env?: Record<string, unknown> } | null;
  try { orig = JSON.parse(original) as typeof orig; } catch { orig = null; }
  const token = orig?.env?.[OAUTH_TOKEN_KEY];
  type Settings = { env?: Record<string, unknown> };
  let cur = null as Settings | null;
  try { cur = JSON.parse(await readFile(f, "utf8")) as Settings | null; } catch { cur = null; }
  if (token === undefined) { await rm(join(home, TOKEN_BACKUP), { force: true }).catch(() => undefined); return; }
  const strippedForm = orig && orig.env ? JSON.stringify({ ...orig, env: Object.fromEntries(Object.entries(orig.env).filter(([k]) => k !== OAUTH_TOKEN_KEY)) }) : null;
  if (!cur || typeof cur !== "object" || Array.isArray(cur) || JSON.stringify(cur) === strippedForm) await writeAtomic(f, original); // 外した後に変わっていなければ元の内容のまま戻す
  else if (!cur.env || typeof cur.env !== "object" || !Object.prototype.hasOwnProperty.call(cur.env, OAUTH_TOKEN_KEY)) {
    await writeAtomic(f, JSON.stringify({ ...cur, env: { ...(cur.env && typeof cur.env === "object" ? cur.env : {}), [OAUTH_TOKEN_KEY]: token } }, null, 2) + "\n");
  }
  await rm(join(home, TOKEN_BACKUP), { force: true }).catch(() => undefined);
}

/** 外した token を戻す（その後の変更は失わない）。 */
export async function restoreSettings(home: string, original: string): Promise<void> {
  await putTokenBack(home, original);
}

/** 成功した時: 退避を消す。 */
export async function discardTokenBackup(home: string): Promise<void> {
  await rm(join(home, TOKEN_BACKUP), { force: true }).catch(() => undefined);
}

/** 起動の時: 試みの途中で落ちて退避が残っていれば、token の key を戻す。戻した home の数を返す。 */
export async function recoverTokenBackups(agentHomesRoot: string): Promise<number> {
  let n = 0;
  let names: string[];
  try { names = await readdir(agentHomesRoot); } catch { return 0; }
  for (const name of names) {
    const home = join(agentHomesRoot, name);
    let original: string;
    try { original = await readFile(join(home, TOKEN_BACKUP), "utf8"); } catch { continue; }
    try { await putTokenBack(home, original); n++; } catch { /* 戻せない時は退避を残す */ }
  }
  return n;
}

const CODEX_ITEM_RE = /^(?:sessions|session_index\.jsonl|state_.*\.sqlite.*|thread_history_.*\.sqlite.*|config\.toml)$/;

async function sizeOf(p: string): Promise<number> {
  let st;
  try { st = await lstat(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const e of await readdir(p).catch(() => [] as string[])) n += await sizeOf(join(p, e));
  return n;
}

export class SwitchCopyError extends Error {}

type SqliteMod = { DatabaseSync: new (path: string, o?: { readOnly?: boolean }) => { exec(sql: string): void; prepare(sql: string): { all(): unknown[]; run(...p: string[]): unknown }; close(): void } };
/** center の runtime で使える sqlite（node:sqlite）。無ければ null（今の写しにする）。 */
async function loadSqlite(): Promise<SqliteMod | null> {
  try { return (await import("node:sqlite")) as unknown as SqliteMod; } catch { return null; }
}
const SQLITE_MAIN_RE = /^(?:state_.*|thread_history_.*)\.sqlite$/;

const sqliteCopyError = (): SwitchCopyError => new SwitchCopyError("codex の会話の sqlite を安全に写せなかった（開けない・壊れている・書き込み中）。切り替えない");

/** 開いて VACUUM INTO で写す。開けない・壊れている時は投げる。 */
function vacuumInto(sqlite: SqliteMod, from: string, to: string, readOnly: boolean): void {
  let db: InstanceType<SqliteMod["DatabaseSync"]> | null = null;
  try {
    db = new sqlite.DatabaseSync(from, readOnly ? { readOnly: true } : {});
    db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
  } finally { try { db?.close(); } catch { /* 閉じられなくても進む */ } }
}

/** 大きさと更新の時刻（写しの間に端末の側が替わったかを見る）。無ければ "-"。 */
async function stampOf(p: string): Promise<string> {
  try { const st = await lstat(p); return `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return "-"; }
}

/**
 * 端末の codex の sqlite を 1 つ写す。端末の側には何も書かない・作らない。
 * - まず file（main と -wal・-journal）を作業の dir（raw）へ写し、写しの側を開いて VACUUM INTO。写しの間に端末の側が替わったら写し直す（3 回まで）。
 * - 書き込みが続いて写せない時だけ、端末の側を readonly で開いて VACUUM INTO（書いている最中でも半端にならない）。
 * 端末の側を先に開かない理由: 配る center の runtime（bun。macOS では OS の SQLite）は、-wal・-shm の無い WAL の db（codex を止めた後の普通の形）を
 * readonly で開けない（0.1.111 で実測）。node は開けるが、端末の dir に -wal・-shm を作る。
 */
async function copySqlite(sqlite: SqliteMod, from: string, to: string, raw: string): Promise<void> {
  const sides = ["", "-wal", "-journal"];
  const stamps = async (): Promise<string> => (await Promise.all(sides.map((x) => stampOf(from + x)))).join("|");
  for (let i = 0; i < 3; i++) {
    await rm(raw, { recursive: true, force: true });
    await mkdir(raw, { mode: 0o700 });
    const before = await stamps();
    try {
      for (const x of sides) if (existsSync(from + x)) await copyFile(from + x, join(raw, `db${x}`), fsc.COPYFILE_FICLONE);
    } catch { continue; } // 写しの間に -wal が消えた等: 写し直す
    if ((await stamps()) !== before) continue;
    try { vacuumInto(sqlite, join(raw, "db"), to, false); } catch { throw sqliteCopyError(); } finally { await rm(raw, { recursive: true, force: true }).catch(() => undefined); }
    return;
  }
  await rm(raw, { recursive: true, force: true }).catch(() => undefined);
  try { vacuumInto(sqlite, from, to, true); } catch { throw sqliteCopyError(); }
}

/**
 * 写した state_*.sqlite の threads.rollout_path（会話の記録の絶対 path）を、端末の置き場から専用の置き場へ向け直す。
 * そのままだと、codex は再開の時に端末の ~/.codex/sessions の記録を開いて書き足す（codex 0.174.0 で実測。写しの側は使われない）。
 * その table・列が無い版は何もしない。
 */
async function retargetRollouts(sqlite: SqliteMod, db: string, srcHome: string, dstHome: string): Promise<void> {
  const srcs = new Set([resolve(srcHome)]);
  try { srcs.add(await realpath(srcHome)); } catch { /* 無い */ }
  let d: InstanceType<SqliteMod["DatabaseSync"]> | null = null;
  try {
    d = new sqlite.DatabaseSync(db);
    if (!d.prepare("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'rollout_path'").all().length) return;
    for (const s of srcs) d.prepare("UPDATE threads SET rollout_path = ? || substr(rollout_path, length(?) + 1) WHERE substr(rollout_path, 1, length(?) + 1) = ? || '/'").run(resolve(dstHome), s, s, s);
  } catch { throw sqliteCopyError(); } finally { try { d?.close(); } catch { /* 閉じられなくても進む */ } }
}

/**
 * codex の会話と設定を端末の置き場から専用の置き場へ写す（move しない・auth.json は写さない）。非同期。
 * 作業は staging（置き場の中の隠し dir）で行い、全部写せてから名前を付ける。途中の失敗で半端な物を残さない。
 * 在る物は上書きしない。disk の空きが足りなければ理由を投げる。戻り値の undo で、この呼びで足した物だけを消す。
 */
export async function copyCodexHome(srcHome: string, dstHome: string): Promise<{ undo: () => Promise<void> }> {
  let names: string[];
  try { names = (await readdir(srcHome)).filter((n) => CODEX_ITEM_RE.test(n)); } catch { return { undo: async () => undefined }; }
  let need = 0;
  for (const n of names) need += (await sizeOf(join(srcHome, n))) * (SQLITE_MAIN_RE.test(n) ? 2 : 1); // sqlite は途中の写しの分も
  await mkdir(dstHome, { recursive: true, mode: 0o700 });
  try {
    const fs = await statfs(dstHome);
    const free = Number(fs.bavail) * Number(fs.bsize);
    if (free < need * 1.1 + 16 * 1024 * 1024) throw new SwitchCopyError(`disk の空きが足りない（必要 ${Math.ceil(need / 1048576)} MB）。会話の写しを作れないので切り替えない`);
  } catch (e) { if (e instanceof SwitchCopyError) throw e; /* 空きを調べられない時は進める */ }
  const stage = join(dstHome, `.bantou-copy-${randomBytes(6).toString("hex")}`);
  const placed: string[] = [];
  const undo = async (): Promise<void> => { for (const p of placed.splice(0)) await rm(p, { recursive: true, force: true }).catch(() => undefined); };
  try {
    await mkdir(stage, { mode: 0o700 });
    const sqlite = names.some((n) => SQLITE_MAIN_RE.test(n)) ? await loadSqlite() : null;
    const vacuumed = new Set<string>();
    if (sqlite) for (const n of names) if (SQLITE_MAIN_RE.test(n)) vacuumed.add(n);
    for (const n of names) {
      const from = join(srcHome, n);
      const to = join(stage, n);
      // vacuum で写した db の -wal・-shm は、内容が main に入っているので写さない
      if (!vacuumed.has(n) && [...vacuumed].some((m) => n.startsWith(`${m}-`))) continue;
      if (vacuumed.has(n)) {
        await copySqlite(sqlite!, from, to, join(stage, ".raw"));
        if (n.startsWith("state_")) await retargetRollouts(sqlite!, to, srcHome, dstHome);
        continue;
      }
      if (n === "config.toml") {
        await writeFile(to, sanitizeCodexConfig(await readFile(from, "utf8"), (k) => log(`codex の config.toml の ${k} は写さない（ログインの道を替える為）`)), { mode: 0o600 });
      } else {
        await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      }
    }
    for (const n of names) {
      if (!existsSync(join(stage, n))) continue;
      const final = join(dstHome, n);
      try { await lstat(final); continue; } catch { /* 無い */ }
      await rename(join(stage, n), final);
      placed.push(final);
    }
  } catch (e) {
    await undo();
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    if (e instanceof SwitchCopyError) throw e;
    throw new SwitchCopyError("codex の会話の写しを作れなかった。切り替えない");
  }
  await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  return { undo };
}

/** 試みの印の読み書き（同期。置き場の中だけ）。 */
export function markSwitching(home: string): void {
  try { mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, SWITCHING_MARK), "", { mode: 0o600 }); } catch { /* 印が書けなくても進める */ }
}
export function finalizeOwn(home: string): void {
  try { writeFileSync(join(home, OWN_MARK), "", { mode: 0o600 }); } catch { /* 無くても行は own */ }
  try { unlinkSync(join(home, SWITCHING_MARK)); } catch { /* 無い */ }
}
export const hasSwitchingMark = (home: string): boolean => { try { return !!lstatSync(join(home, SWITCHING_MARK)); } catch { return false; } };
export const homeExists = (home: string): boolean => existsSync(home);
