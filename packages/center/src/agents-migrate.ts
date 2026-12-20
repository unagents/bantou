// agents.json の v1 → v2 の移行（docs/design/named-agents.md A.3）。center の起動の 1 回目に 1 回だけ。冪等。
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync, mkdirSync, constants as fsc } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { classifyStoredModel, type ModelCatalog } from "@agent-hand/bantou-agent-runtime";
import { atomicWriteSync, backupOnce, sweepStaleTmp } from "./atomic-file.js";
import { checkExecutableQuick, isKind, readRemovedDefaults, type AgentKind, type NamedAgentRecord } from "./named-agents.js";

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

/** 記録に、その既定の agent を使う session が在るか（agentId の無い記録は claude の物）。 */
function usesKind(dir: string, files: string[], kind: AgentKind): boolean {
  for (const f of files) {
    const j = readJson(join(dir, f)) as { sessions?: unknown } | unknown[] | undefined;
    const list = Array.isArray(j) ? j : Array.isArray((j as { sessions?: unknown } | undefined)?.sessions) ? ((j as { sessions: unknown[] }).sessions) : [];
    for (const r of list as { agent?: unknown; agentId?: unknown }[]) {
      if (!r || typeof r !== "object") continue;
      if (r.agentId === kind || r.agent === kind) return true;
      if (kind === "claude" && r.agentId === undefined && (r.agent === undefined || r.agent === null)) return true;
    }
  }
  return false;
}

export function migrateAgentsV2(opts: MigrateOpts): MigrateResult {
  const log = opts.log ?? (() => undefined);
  const file = join(opts.dir, "agents.json");
  const sessionFiles = opts.sessionFiles ?? ["sessions.json", "agent-sessions.json"];
  let cur: ({ version?: unknown; agents?: unknown; defaultAgentId?: unknown } & Record<string, unknown>) | undefined;
  const hasAgentsFile = existsSync(file);
  if (hasAgentsFile) {
    cur = readJson(file) as typeof cur;
    if (cur === undefined || cur === null || typeof cur !== "object") { log("agents.json を読めないので移行しない"); return "unreadable"; }
    if (cur.version === 2) return "already-v2";
  }
  const previous = hasAgentsFile || sessionFiles.some((f) => existsSync(join(opts.dir, f)));
  if (!previous) return "fresh";
  const rows: NamedAgentRecord[] = Array.isArray(cur?.agents)
    ? (cur!.agents as NamedAgentRecord[]).filter((a) => a && typeof a.id === "string" && typeof a.name === "string" && isKind(a.kind)).map((a) => ({ ...a }))
    : [];
  if (hasAgentsFile) {
    const bak = `${file}.v1.bak`;
    if (!existsSync(bak)) { try { copyFileSync(file, bak, fsc.COPYFILE_EXCL); } catch { /* 先に在る */ } }
  }
  const created = (opts.now ?? (() => new Date()))().toISOString();
  const ownLogin = (k: AgentKind): boolean => existsSync(join(opts.dir, "agent-homes", k, ".bantou-own-login"));
  const removed = readRemovedDefaults(opts.dir);
  const add = (kind: AgentKind): void => {
    if (rows.some((r) => r.id === kind)) return;
    // 利用者が外した行は足さない。ただし、その id を使う session の記録が在る時は足す（session が起きなくなる方が困る）
    if (removed.includes(kind) && !usesKind(opts.dir, sessionFiles, kind)) { log(`外された ${kind} の行は足さない`); return; }
    let name: string = kind;
    if (rows.some((r) => r.name === name)) name = `${kind} (端末)`;
    rows.unshift({ id: kind, name, kind, createdAt: created, home: ownLogin(kind) ? "own" : "terminal", method: null });
  };
  add("claude");
  const codexOk = opts.codexExecutableOk ?? (() => false);
  if (codexOk() || usesKind(opts.dir, sessionFiles, "codex")) add("codex");
  // 並びは claude・codex を先頭に（unshift の順で codex が前に来るので揃える）
  rows.sort((a, b) => (rank(a) - rank(b)));
  mkdirSync(opts.dir, { recursive: true });
  // 知らない top-level の key は捨てずに引き継ぐ（defaultAgentId も）
  const carried: Record<string, unknown> = {};
  if (cur) for (const [k, v] of Object.entries(cur)) if (k !== "version" && k !== "agents" && k !== "defaultAgentId") carried[k] = v;
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...carried, version: 2, agents: rows, ...(cur && "defaultAgentId" in cur ? { defaultAgentId: cur.defaultAgentId } : {}) }, null, 2) + "\n", { mode: 0o600 });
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

export interface FillModelsOpts {
  dir: string;
  /** 種類（plugin id）ごとの catalog。null・undefined = 得られない（SDK の無い JAI 等）。 */
  catalogOf: (kind: AgentKind) => ModelCatalog | null | undefined;
  /** center 共通の今の model（claude の行の既定の元）。catalog の id / value と一致すればその id。 */
  currentModel?: string | null;
  log?: (msg: string) => void;
}
export type FillModelsResult = { status: "none" | "unreadable" | "unchanged" | "filled"; filled: string[]; pending: string[] };

export const MODEL_BACKUP_SUFFIX = ".pre-model.bak";

/**
 * 行の defaultModelId の移行（冪等）。欠けている行だけを埋める。既存の値・session の割当・実効のモデルには触らない。
 * catalog が得られない行は埋めず（「モデル未定」= 項目が無い）、得られた次の起動で埋める。
 * 書く前に設定 file の backup を 1 つ（先に在れば作らない）。version は上げない。
 */
export function fillDefaultModels(opts: FillModelsOpts): FillModelsResult {
  const log = opts.log ?? (() => undefined);
  const file = join(opts.dir, "agents.json");
  if (!existsSync(file)) return { status: "none", filled: [], pending: [] };
  sweepStaleTmp(file);
  let j: Record<string, unknown> | undefined;
  try { const v = JSON.parse(readFileSync(file, "utf8")); j = v && typeof v === "object" && !Array.isArray(v) ? v : undefined; } catch { j = undefined; }
  if (!j || !Array.isArray(j.agents)) { log("agents.json を読めないので defaultModelId を埋めない"); return { status: "unreadable", filled: [], pending: [] }; }
  const filled: string[] = [];
  const pending: string[] = [];
  const rows = (j.agents as unknown[]).map((a) => {
    const r = a as Record<string, unknown> | null;
    if (!r || typeof r !== "object" || typeof r.id !== "string" || !isKind(r.kind)) return a;
    if (typeof r.defaultModelId === "string" && r.defaultModelId.trim()) return a;
    const kind = r.kind as AgentKind;
    const cat = opts.catalogOf(kind);
    if (!cat) { pending.push(r.id); return a; }
    let id = cat.recommendedModelId;
    if (kind === "claude") { const c = classifyStoredModel(cat, opts.currentModel); if (c.kind === "selected") id = c.id; }
    filled.push(r.id);
    return { ...r, defaultModelId: id };
  });
  if (pending.length) log(`catalog が無いのでモデル未定のまま: ${pending.join(", ")}`);
  if (filled.length === 0) return { status: "unchanged", filled, pending };
  backupOnce(file, file + MODEL_BACKUP_SUFFIX);
  atomicWriteSync(file, JSON.stringify({ ...j, agents: rows }, null, 2) + "\n");
  log(`defaultModelId を埋めた: ${filled.join(", ")}`);
  return { status: "filled", filled, pending };
}
