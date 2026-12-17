// agents.json の v1 → v2 の移行（docs/design/named-agents.md A.3）。center の起動の 1 回目に 1 回だけ。冪等。
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync, mkdirSync, constants as fsc } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { checkExecutableQuick, type AgentKind, type NamedAgentRecord } from "./named-agents.js";

export interface MigrateOpts {
  /** center の設定 dir（agents.json・sessions.json・agent-sessions.json・agent-homes/）。 */
  dir: string;
  /** codex の実行 file が在るか。省く = 何も在る事にしない。 */
  codexExecutableOk?: () => boolean;
  /** sessions の記録 file の名前（既定 sessions.json・agent-sessions.json）。 */
  sessionFiles?: string[];
  log?: (msg: string) => void;
  now?: () => Date;
}

export type MigrateResult = "already-v2" | "fresh" | "migrated" | "unreadable";

function readJson(p: string): unknown {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; }
}

/** 記録に codex の session が在るか。 */
function usesCodex(dir: string, files: string[]): boolean {
  for (const f of files) {
    const j = readJson(join(dir, f)) as { sessions?: unknown } | unknown[] | undefined;
    const list = Array.isArray(j) ? j : Array.isArray((j as { sessions?: unknown } | undefined)?.sessions) ? ((j as { sessions: unknown[] }).sessions) : [];
    for (const r of list as { agent?: unknown; agentId?: unknown }[]) {
      if (r && (r.agent === "codex" || r.agentId === "codex")) return true;
    }
  }
  return false;
}

export function migrateAgentsV2(opts: MigrateOpts): MigrateResult {
  const log = opts.log ?? (() => undefined);
  const file = join(opts.dir, "agents.json");
  const sessionFiles = opts.sessionFiles ?? ["sessions.json", "agent-sessions.json"];
  let cur: { version?: unknown; agents?: unknown } | undefined;
  const hasAgentsFile = existsSync(file);
  if (hasAgentsFile) {
    cur = readJson(file) as typeof cur;
    if (cur === undefined || cur === null || typeof cur !== "object") { log("agents.json を読めないので移行しない"); return "unreadable"; }
    if (cur.version === 2) return "already-v2";
  }
  const previous = hasAgentsFile || sessionFiles.some((f) => existsSync(join(opts.dir, f)));
  if (!previous) return "fresh";
  const rows: NamedAgentRecord[] = Array.isArray(cur?.agents)
    ? (cur!.agents as NamedAgentRecord[]).filter((a) => a && typeof a.id === "string" && typeof a.name === "string" && (a.kind === "claude" || a.kind === "codex")).map((a) => ({ ...a }))
    : [];
  if (hasAgentsFile) {
    const bak = `${file}.v1.bak`;
    if (!existsSync(bak)) { try { copyFileSync(file, bak, fsc.COPYFILE_EXCL); } catch { /* 先に在る */ } }
  }
  const created = (opts.now ?? (() => new Date()))().toISOString();
  const ownLogin = (k: AgentKind): boolean => existsSync(join(opts.dir, "agent-homes", k, ".bantou-own-login"));
  const add = (kind: AgentKind): void => {
    if (rows.some((r) => r.id === kind)) return;
    let name: string = kind;
    if (rows.some((r) => r.name === name)) name = `${kind} (端末)`;
    rows.unshift({ id: kind, name, kind, createdAt: created, home: ownLogin(kind) ? "own" : "terminal", method: null });
  };
  add("claude");
  const codexOk = opts.codexExecutableOk ?? (() => false);
  if (codexOk() || usesCodex(opts.dir, sessionFiles)) add("codex");
  // 並びは claude・codex を先頭に（unshift の順で codex が前に来るので揃える）
  rows.sort((a, b) => (rank(a) - rank(b)));
  mkdirSync(opts.dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 2, agents: rows }, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  log(`agents.json を version 2 に移行した（行 ${rows.length}）`);
  return "migrated";
}

const rank = (a: NamedAgentRecord): number => (a.id === "claude" ? 0 : a.id === "codex" ? 1 : 2);

/** codex の実行 file が在るかを、既定の場所と PATH から軽く見る（--version は走らせない）。 */
export function codexExecutableExists(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME ?? ""): boolean {
  const dirs = (env.PATH ?? "").split(":").filter(Boolean);
  if (home) dirs.push(join(home, ".local", "bin"), join(home, ".npm-global", "bin"), "/opt/homebrew/bin", "/usr/local/bin");
  return dirs.some((d) => checkExecutableQuick(join(d, "codex")).ok);
}
