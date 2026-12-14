// 名前つきの agent（docs/design/named-agents.md 第 3 章・7.1）の保存と検査。
// 既定の agent（id claude・codex）は file に書かず、常に在る物として返す。
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, rename, stat, writeFile, access, constants as fsc } from "node:fs/promises";
import { mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { CODEX_MIN_VERSION, parseCodexVersion, versionAtLeast } from "./agents/codex/path.js";

export type AgentKind = "claude" | "codex";
export const AGENT_KINDS: readonly AgentKind[] = ["claude", "codex"];
export const DEFAULT_AGENT_IDS: readonly string[] = AGENT_KINDS;
export const VERSION_TIMEOUT_MS = 5000;

export interface NamedAgentRecord {
  id: string;
  name: string;
  kind: AgentKind;
  /** 指定された実行 file の path。省く = 既定の探し方。 */
  path?: string;
  createdAt: string;
}

export interface NamedAgent extends NamedAgentRecord {
  isDefault: boolean;
}

interface AgentsFile {
  version: 1;
  agents: NamedAgentRecord[];
  /** 既定の agent の path の上書き。 */
  defaults?: Partial<Record<AgentKind, { path?: string }>>;
}

export class NamedAgentError extends Error {}

const NAME_RE = /^[^\s\u0000-\u001f\u007f/\\][^\u0000-\u001f\u007f/\\]{0,38}[^\s\u0000-\u001f\u007f/\\]$|^[^\s\u0000-\u001f\u007f/\\]$/u;

export function validateName(name: string): string | null {
  if (typeof name !== "string" || name.length === 0) return "名前が空";
  if ([...name].length > 40) return "名前が長すぎる（40 文字まで）";
  if (!NAME_RE.test(name)) return "名前に使えない文字が在る（前後の空白・制御文字・/ \\）";
  return null;
}

export function isKind(k: unknown): k is AgentKind {
  return k === "claude" || k === "codex";
}

/** shell の記号・空白・制御文字を含む path を断る（shell は元から通さないが、記号を含む path は保存しない）。 */
export function validatePathString(p: string): string | null {
  if (typeof p !== "string" || p.length === 0) return "path が空";
  if (!isAbsolute(p)) return "path は絶対 path にする";
  if (/[\s\u0000-\u001f\u007f]/u.test(p)) return "path に空白・制御文字を含められない";
  if (/[;&|`$<>(){}*?!"'\\[\]~#]/u.test(p)) return "path に shell の記号を含められない";
  return null;
}

export function parseClaudeVersion(out: string): string | null {
  if (!out.includes("(Claude Code)")) return null;
  const m = /(\d+\.\d+\.\d+)/.exec(out);
  return m ? m[1]! : null;
}

export type ExecutableCheck =
  | { ok: true; kind: AgentKind; resolvedPath: string; version: string }
  | { ok: false; reason: string };

export interface CheckDeps {
  realpath(p: string): Promise<string>;
  isFile(p: string): Promise<boolean>;
  isExecutable(p: string): Promise<boolean>;
  /** shell を通さずに `<path> --version` を走らせ、stdout を返す。 */
  runVersion(p: string): Promise<string>;
  /** claude の最小の版（無ければ検査しない）。今の center には claude の最小の版の定数が無いので、既定（defaultCheckDeps）では検査しない。 */
  claudeMinVersion?: string;
}

export const defaultCheckDeps = (): CheckDeps => ({
  realpath: (p) => realpath(p),
  isFile: async (p) => (await stat(p)).isFile(),
  isExecutable: async (p) => { try { await access(p, fsc.X_OK); return true; } catch { return false; } },
  runVersion: (p) => new Promise((res, rej) => {
    // 引数の配列・空に近い env（home を渡さない）・短い上限。
    execFile(p, ["--version"], { timeout: VERSION_TIMEOUT_MS, env: { PATH: process.env.PATH ?? "" }, shell: false }, (err, stdout) => {
      if (err) rej(err); else res(String(stdout));
    });
  }),
});

/** 7.1 の検査: 絶対 path・記号なし・realpath・通常の file・実行権・`--version` で種類と最小の版。 */
export async function checkExecutable(kind: AgentKind, p: string, deps: CheckDeps = defaultCheckDeps()): Promise<ExecutableCheck> {
  if (!isKind(kind)) return { ok: false, reason: `種類が不明（${String(kind)}）` };
  const bad = validatePathString(p);
  if (bad) return { ok: false, reason: bad };
  let resolved: string;
  try { resolved = await deps.realpath(p); } catch { return { ok: false, reason: "path の file が無い" }; }
  try { if (!(await deps.isFile(resolved))) return { ok: false, reason: "path が通常の file ではない" }; } catch { return { ok: false, reason: "path の file が無い" }; }
  if (!(await deps.isExecutable(resolved))) return { ok: false, reason: "path の file に実行権が無い" };
  let out: string;
  try { out = await deps.runVersion(resolved); } catch { return { ok: false, reason: "--version が失敗した" }; }
  if (kind === "claude") {
    const v = parseClaudeVersion(out);
    if (!v) return { ok: false, reason: "claude の実行 file ではない（--version に (Claude Code) が無い）" };
    if (deps.claudeMinVersion && !versionAtLeast(v, deps.claudeMinVersion)) return { ok: false, reason: `claude の版が古い（${v}。${deps.claudeMinVersion} 以上が要る）` };
    return { ok: true, kind, resolvedPath: resolved, version: v };
  }
  const v = out.includes("codex-cli") ? parseCodexVersion(out) : null;
  if (!v) return { ok: false, reason: "codex の実行 file ではない（--version に codex-cli が無い）" };
  if (!versionAtLeast(v, CODEX_MIN_VERSION)) return { ok: false, reason: `codex の版が古い（${v}。${CODEX_MIN_VERSION} 以上が要る）` };
  return { ok: true, kind, resolvedPath: resolved, version: v };
}

export interface NamedAgentStoreOpts {
  /** center の設定 dir（agents.json と agent-homes/ を置く）。 */
  dir: string;
  check?: (kind: AgentKind, p: string) => Promise<ExecutableCheck>;
  /** 使っている session の数（削除を断る判定）。 */
  sessionsUsing?: (id: string) => string[];
  now?: () => Date;
  newId?: () => string;
}

export interface NamedAgentStore {
  list(): Promise<NamedAgent[]>;
  get(id: string): Promise<NamedAgent | null>;
  create(input: { name: string; kind: string; path?: string | null }): Promise<NamedAgent>;
  update(id: string, input: { name?: string | null; path?: string | null; clearPath?: boolean | null }): Promise<NamedAgent>;
  remove(id: string): Promise<boolean>;
  /** agent ごとの置き場（既定の agent は null = 今の home のまま）。dir を 0700 で作る。 */
  ensureHome(id: string): Promise<string | null>;
  /**
   * 起動の差分（同期。session の起動の組み立てから呼ぶ）。既定の agent・無い id は null（= 今と同じ起動）。
   * 名前つきの agent は executable（path の指定が在る時だけ）と置き場の env（CLAUDE_CONFIG_DIR / CODEX_HOME）を返し、置き場の dir を 0700 で作る。
   */
  launchFor(id: string): { kind: AgentKind; executable?: string; env: Record<string, string> } | null;
  /** 同期の版の get（無い・壊れた file は既定の 2 つだけ）。 */
  getSync(id: string): NamedAgent | null;
  /**
   * 実行 file の版（`--version`）。path ごとに覚えておき、path が変わった時と refresh の時だけ取り直す。
   * path の無い agent（既定の探し方）は null と理由（版は agents query の解決結果を見る）。
   */
  versionOf(a: NamedAgent, refresh?: boolean): Promise<{ version: string | null; versionReason: string | null }>;
}

export function createNamedAgentStore(opts: NamedAgentStoreOpts): NamedAgentStore {
  const file = join(opts.dir, "agents.json");
  const check = opts.check ?? ((k, p) => checkExecutable(k, p));
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => `a-${randomBytes(3).toString("hex")}`);
  const using = opts.sessionsUsing ?? (() => []);
  // 版の覚え（kind と path ごと。path が変われば別の key になるので取り直しになる）
  const versions = new Map<string, Promise<{ version: string | null; versionReason: string | null }>>();

  async function load(): Promise<AgentsFile> {
    let raw: string;
    try { raw = await readFile(file, "utf8"); } catch { return { version: 1, agents: [] }; }
    const j = JSON.parse(raw) as Partial<AgentsFile>;
    const agents = Array.isArray(j.agents) ? j.agents.filter((a) => a && typeof a.id === "string" && typeof a.name === "string" && isKind(a.kind) && !DEFAULT_AGENT_IDS.includes(a.id)) : [];
    return { version: 1, agents, defaults: j.defaults };
  }
  function loadSync(): AgentsFile {
    let raw: string;
    try { raw = readFileSync(file, "utf8"); } catch { return { version: 1, agents: [] }; }
    try {
      const j = JSON.parse(raw) as Partial<AgentsFile>;
      const agents = Array.isArray(j.agents) ? j.agents.filter((a) => a && typeof a.id === "string" && typeof a.name === "string" && isKind(a.kind) && !DEFAULT_AGENT_IDS.includes(a.id)) : [];
      return { version: 1, agents, defaults: j.defaults };
    } catch { return { version: 1, agents: [] }; }
  }
  async function save(f: AgentsFile): Promise<void> {
    await mkdir(opts.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(f, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, file);
  }
  function all(f: AgentsFile): NamedAgent[] {
    const defs: NamedAgent[] = AGENT_KINDS.map((k) => ({ id: k, name: k, kind: k, createdAt: "", isDefault: true, ...(f.defaults?.[k]?.path ? { path: f.defaults[k]!.path } : {}) }));
    return [...defs, ...f.agents.map((a) => ({ ...a, isDefault: false }))];
  }
  async function checkPath(kind: AgentKind, p: string): Promise<void> {
    const r = await check(kind, p);
    if (!r.ok) throw new NamedAgentError(r.reason);
  }

  return {
    async list() { return all(await load()); },
    async get(id) { return all(await load()).find((a) => a.id === id) ?? null; },
    async create(input) {
      if (!isKind(input.kind)) throw new NamedAgentError(`種類が不明（${String(input.kind)}）`);
      const bad = validateName(input.name);
      if (bad) throw new NamedAgentError(bad);
      const f = await load();
      if (all(f).some((a) => a.name === input.name)) throw new NamedAgentError(`名前「${input.name}」は使われている`);
      if (input.path) await checkPath(input.kind, input.path);
      let id = newId();
      while (all(f).some((a) => a.id === id)) id = newId();
      const rec: NamedAgentRecord = { id, name: input.name, kind: input.kind, ...(input.path ? { path: input.path } : {}), createdAt: now().toISOString() };
      f.agents.push(rec);
      await save(f);
      return { ...rec, isDefault: false };
    },
    async update(id, input) {
      const f = await load();
      const cur = all(f).find((a) => a.id === id);
      if (!cur) throw new NamedAgentError(`agent「${id}」が無い`);
      if (input.name != null && input.name !== cur.name) {
        if (cur.isDefault) throw new NamedAgentError("既定の agent の名前は変えられない");
        const bad = validateName(input.name);
        if (bad) throw new NamedAgentError(bad);
        if (all(f).some((a) => a.name === input.name)) throw new NamedAgentError(`名前「${input.name}」は使われている`);
      }
      if (input.path) await checkPath(cur.kind, input.path);
      const nextPath = input.clearPath ? undefined : (input.path || cur.path);
      if (cur.isDefault) {
        const k = cur.kind;
        const defaults = { ...(f.defaults ?? {}) };
        if (nextPath) defaults[k] = { path: nextPath }; else delete defaults[k];
        f.defaults = defaults;
      } else {
        const i = f.agents.findIndex((a) => a.id === id);
        const rec: NamedAgentRecord = { id, name: input.name ?? cur.name, kind: cur.kind, createdAt: cur.createdAt, ...(nextPath ? { path: nextPath } : {}) };
        f.agents[i] = rec;
      }
      await save(f);
      return all(f).find((a) => a.id === id)!;
    },
    async remove(id) {
      if (DEFAULT_AGENT_IDS.includes(id)) throw new NamedAgentError("既定の agent は外せない");
      const f = await load();
      const i = f.agents.findIndex((a) => a.id === id);
      if (i < 0) throw new NamedAgentError(`agent「${id}」が無い`);
      const s = using(id);
      if (s.length > 0) throw new NamedAgentError(`この agent を使う session が在る: ${s.join(", ")}`);
      f.agents.splice(i, 1);
      await save(f);
      return true;
    },
    async ensureHome(id) {
      if (DEFAULT_AGENT_IDS.includes(id)) return null;
      if (!/^a-[0-9a-z]+$/.test(id)) throw new NamedAgentError(`agent の id が不正（${id}）`);
      const root = join(opts.dir, "agent-homes");
      await mkdir(root, { recursive: true, mode: 0o700 });
      const d = join(root, id);
      await mkdir(d, { recursive: true, mode: 0o700 });
      return d;
    },
    async versionOf(a, refresh) {
      if (!a.path) return { version: null, versionReason: "既定の探し方の実行 file（版はここでは取らない）" };
      const key = `${a.kind}\0${a.path}`;
      let p = versions.get(key);
      if (!p || refresh) {
        p = check(a.kind, a.path).then((r) => (r.ok ? { version: r.version, versionReason: null } : { version: null, versionReason: r.reason }));
        versions.set(key, p);
      }
      return p;
    },
    getSync(id) {
      return all(loadSync()).find((a) => a.id === id) ?? null;
    },
    launchFor(id) {
      // 既定の agent は今の起動のまま（1 byte も変えない）。defaults の path の上書きは次の段で扱う
      if (DEFAULT_AGENT_IDS.includes(id)) return null;
      if (!/^a-[0-9a-z]+$/.test(id)) return null;
      const a = loadSync().agents.find((x) => x.id === id);
      if (!a) return null;
      const root = join(opts.dir, "agent-homes");
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const d = join(root, id);
      mkdirSync(d, { recursive: true, mode: 0o700 });
      return { kind: a.kind, ...(a.path ? { executable: a.path } : {}), env: { [homeEnvName(a.kind)]: d } };
    },
  };
}

/** home の env の名前（種類ごと）。 */
export function homeEnvName(kind: AgentKind): string {
  return kind === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
}
