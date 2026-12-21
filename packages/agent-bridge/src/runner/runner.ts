/**
 * 管理下の実行子（#82）。パックの entrypoint を子 process でだけ読み込み、既存の契約（probe / start → events・send・interrupt・close）を写す。
 * 子の異常終了・応答なし・互換性の不一致は、理由つきの error と run_end にして本体を落とさない。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ASK_RUN_ENDED, type AgentDeps, type AgentHandle, type AgentInstance, type AgentPlugin, type HandleCapabilities, type ProbeHost, type ProbeResult, type RunInput, type RunRequest, type SendReceipt, type SendStarted } from "../runtime/contract.ts";
import type { AgentManifest } from "../runtime/manifest.ts";
import type { RunEnd, RuntimeEvent } from "../runtime/events.ts";
import type { RunErrorCode } from "../runtime/errors.ts";
import { AgentRuntimeError } from "../runtime/errors.ts";
import { defaultReadConfigPath } from "../distribution/credentials.ts";
import { isGroupAlive, killGroup, withoutClaudeParentMarkers } from "../runtime/process/index.ts";
import type { LaunchPlan } from "./loader.ts";
import { findClaude } from "../plugins/claude/path.ts";

export const CHILD_PROTOCOL = 2;
const HOST_SCRIPT = fileURLToPath(new URL("./child-host.mjs", import.meta.url));
/**
 * 子の env の方針: 今の Claude / Codex の CLI に渡している env と同じ（親の env。CLI が自分のログインを読めるよう HOME・XDG_*・PATH 等も渡す）。
 * 違いは 2 つだけ: (1) Claude の「親の session の印」は外す（withoutClaudeParentMarkers と同じ）、(2) パッケージ取得の資格は必ず除く。
 * 許可 = 上の除外以外の全部（名前の一覧ではなく、除く物の一覧で守る）。request.env は既存と同じく足す（ただし資格は除く）。
 */
export const CHILD_ENV_DENY_NAMES = ["NPM_TOKEN", "NODE_AUTH_TOKEN", "NPM_CONFIG_USERCONFIG", "NPM_CONFIG_GLOBALCONFIG", "BUN_AUTH_TOKEN", "YARN_NPM_AUTH_TOKEN", "BANTOU_PACKAGE_READ"] as const;
/** 名前の形で除く資格: npm_config_*（authToken・_auth・password）、`//registry/:_authToken` 形、BANTOU_PACKAGE_READ*。 */
export const CHILD_ENV_DENY_PATTERNS: readonly RegExp[] = [/^npm_config_.*(authtoken|_auth|password)$/i, /:_?(authtoken|auth|password)$/i, /^BANTOU_PACKAGE_READ/i, /^BUN_CONFIG_.*(token|auth|password)/i];
/** 値の形で除く資格: `scheme://user[:pass]@host`（NPM_CONFIG_REGISTRY など、registry の URL に認証を埋めた物）。 */
const EMBEDDED_AUTH = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]+(?::[^\s/?#@]*)?@/i;

/** ~/.config/bantou/package-read.json の中の文字列（token など）を集める。読めなければ空。 */
function readConfigSecrets(path: string): string[] {
  try {
    const out: string[] = [];
    const walk = (v: unknown): void => { if (typeof v === "string") { if (v.length >= 8) out.push(v); } else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x); };
    walk(JSON.parse(readFileSync(path, "utf8")));
    return out;
  } catch { return []; }
}
function dropCredentials(env: Record<string, string | undefined>, configPath: string): Record<string, string> {
  const secrets = readConfigSecrets(configPath);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if ((CHILD_ENV_DENY_NAMES as readonly string[]).includes(k.toUpperCase()) || CHILD_ENV_DENY_PATTERNS.some((r) => r.test(k))) continue;
    if (secrets.some((x) => v.includes(x)) || EMBEDDED_AUTH.test(v)) continue;
    out[k] = v;
  }
  return out;
}

export function buildChildEnv(plan: Pick<LaunchPlan, "pluginId" | "version" | "execution">, parent: NodeJS.ProcessEnv = process.env, requestEnv: Record<string, string> = {}, hostDeps: { resolveExecutable?: boolean } = {}, configPath: string = defaultReadConfigPath()): Record<string, string> {
  const env = dropCredentials({ ...withoutClaudeParentMarkers(parent), ...requestEnv }, configPath);
  env.BANTOU_PLUGIN_ID = plan.pluginId;
  env.BANTOU_PLUGIN_VERSION = plan.version;
  env.BANTOU_EXEC_SETTINGS = JSON.stringify(plan.execution.settings);
  env.BANTOU_HOST_DEPS = JSON.stringify(hostDeps);
  return env;
}

export type ManagedOptions = {
  /** 子の読み込み（ready）を待つ上限。既定は execution.startupTimeoutMs。 */
  startupTimeoutMs?: number;
  /** 子の各 request の返事を待つ上限。既定 30 秒。 */
  requestTimeoutMs?: number;
  /** close で、子が自分で終わるのを待つ上限。既定 2 秒。その後 SIGTERM → SIGKILL。 */
  closeGraceMs?: number;
  /** 子の実行ファイル。既定は本体と同じ runtime（node / bun）。 */
  execPath?: string;
  parentEnv?: NodeJS.ProcessEnv;
  /** 子の pid を知らせる（test・終了確認用）。 */
  onSpawn?(pid: number): void;
  /** 本体の deps（approval・credentials・fs・cli・logger・resolveExecutable）。子からの問いはここへ往復する。無い時は承認は deny、他は使えない。 */
  deps?: AgentDeps;
  /** start の戻りで使う能力の初期値（start は同期なので、子の返事の前に要る）。子の返事が来たら本物に置き換わる。既定は manifest から導く。 */
  capabilities?: HandleCapabilities;
  /** 資格の file（既定 ~/.config/bantou/package-read.json）。この file の中身を持つ env は子へ渡さない。 */
  readConfigPath?: string;
  /** 子が resolveExecutable で解かせてよい名前（plugin が既存で使う CLI 名。例 Claude の "claude"・Codex の "codex"）。manifest の cliName は常に許す。それ以外は拒む。 */
  allowedExecutables?: readonly string[];
};

type Pending = { resolve(v: unknown): void; reject(e: Error & { code?: string }): void; timer: ReturnType<typeof setTimeout> };
const err = (code: string, message: string) => Object.assign(new Error(message), { code });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const toRuntimeError = (e: unknown): AgentRuntimeError => {
  if (e instanceof AgentRuntimeError) return e;
  const x = e as Error & { code?: string };
  return new AgentRuntimeError((x.code as AgentRuntimeError["code"]) ?? "plugin_error", x.message);
};

/** 関数を { $fn: path } に置き換える（hooks・providerOptions の callback）。子が同じ path で呼び返す。 */
function stripFunctions(v: unknown, path: string, fns: Set<string>): unknown {
  if (typeof v === "function") { fns.add(path); return { $fn: path }; }
  if (Array.isArray(v)) return v.map((x, i) => stripFunctions(x, `${path}.${i}`, fns));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, stripFunctions(x, `${path}.${k}`, fns)]));
  return v;
}
/** own property だけを辿る（prototype 連鎖・constructor などは辿らない）。 */
function lookup(root: unknown, path: string): { fn?: (...a: unknown[]) => unknown; self?: unknown } {
  let self: unknown = undefined, cur: unknown = root;
  for (const k of path.split(".")) {
    if (cur === null || (typeof cur !== "object" && typeof cur !== "function") || !Object.hasOwn(cur as object, k)) return {};
    self = cur; cur = (cur as Record<string, unknown>)[k];
  }
  return typeof cur === "function" ? { fn: cur as (...a: unknown[]) => unknown, self } : {};
}

/** 子の問いを絞る範囲。子は本体と同じ OS user で動くので fs は多重の守り。本体だけが持つ権限（deps）を子に広げない事が目的。 */
type Scope = {
  /** 読み書きできる根（plan.dir・request.cwd。probe では plan.dir と cwd 用の HOME） */
  roots: string[];
  /** cli.launch の cwd の根 */
  cwdRoots: string[];
  /** probe の cwd が根の無い "/" の時のため、完全一致で許す cwd */
  cwdExact?: string[];
  /** cli.launch の env の上限（request.env。probe では host.env） */
  envCap: Record<string, string | undefined>;
  /** credentials.resolve が受ける参照（request.profileRef） */
  profileRefs: string[];
};
type Ctx = { deps?: AgentDeps; request?: RunRequest; requestEnv?: Record<string, string>; hookPaths?: Set<string>; scope?: Scope };

const real = (p: string): string => {
  const abs = resolve(p);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try { return join(realpathSync(cur), ...tail.reverse()); } catch { const up = dirname(cur); if (up === cur) return abs; tail.push(cur.slice(up.length).replace(/^[\\/]+/, "")); cur = up; }
  }
};
/** fs の検査: 絶対・`..` 無し・NUL 無し。通った時だけ、解決後（symlink を辿った）path を返す。 */
const checkedPath = (p: unknown): string | null => {
  if (typeof p !== "string" || !p || p.includes("\0") || !isAbsolute(p) || p.split(/[\\/]/).includes("..")) return null;
  return real(p);
};
const under = (p: string, root: string): boolean => { const a = real(p), b = real(root); return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep); };
const underAny = (p: unknown, roots: string[]): boolean => typeof p === "string" && isAbsolute(p) && roots.some((r) => under(p, r));
/** cli-adapter の cliName を、子の env の PATH で解く（child-host.mjs の resolveCli と同じ）。 */
function resolveCliName(name: unknown, pathEnv: string | undefined): string | null {
  if (typeof name !== "string" || !/^[A-Za-z0-9._-]+$/.test(name)) return null;
  for (const d of (pathEnv ?? "").split(delimiter)) {
    if (!d) continue;
    const p = join(d, name);
    try { if (statSync(p).isFile()) { accessSync(p, constants.X_OK); return p; } } catch { /* 次 */ }
  }
  return null;
}

/** 子 1 本。state が alive の間だけ request を受ける。 */
class Child {
  private readonly proc: ChildProcess;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private exited = false;
  exitInfo?: { code: number | null; signal: string | null };
  fatal?: { code: string; message: string };
  stderrTail = "";
  readonly ready: Promise<void>;
  onEvent: (e: RuntimeEvent) => void = () => {};
  onExit: () => void = () => {};
  /** 本体の側で子の代わりに持っている物 */
  private readonly asks = new Map<number, AbortController>();
  private readonly procs = new Map<number, { p: import("../runtime/contract.ts").CliProcess; killed: boolean }>();
  private cliSeq = 0;
  private stopping = false;
  /** cli.launch の cmd に許す物: deps.resolveExecutable が返した path と、cli-adapter の cliName の解決結果 */
  private readonly execs = new Set<string>();
  private readonly childPath: string | undefined;
  private readonly started = new Map<number, { p: Promise<SendStarted>; res(v: SendStarted): void; done: boolean }>();

  constructor(private readonly plan: LaunchPlan, private readonly o: ManagedOptions, private readonly ctx: Ctx = {}) {
    const childEnv = buildChildEnv(plan, o.parentEnv, ctx.requestEnv, { resolveExecutable: typeof ctx.deps?.resolveExecutable === "function" || (o.allowedExecutables?.length ?? 0) > 0 }, o.readConfigPath);
    if (plan.kind === "cli-adapter" && plan.manifest.entrypoint.cliName) childEnv.BANTOU_CLI_NAME = plan.manifest.entrypoint.cliName;
    this.childPath = childEnv.PATH;
    this.proc = spawn(o.execPath ?? process.execPath, [HOST_SCRIPT, plan.kind, plan.entry], {
      cwd: plan.dir, env: childEnv, stdio: ["pipe", "pipe", "pipe"], detached: true,
    });
    if (this.proc.pid !== undefined) o.onSpawn?.(this.proc.pid);
    this.proc.stdin!.on("error", () => {});
    this.proc.stderr!.on("data", (d) => { this.stderrTail = (this.stderrTail + d).slice(-500); });
    let markReady!: () => void, markFail!: (e: Error) => void;
    this.ready = new Promise<void>((res, rej) => { markReady = res; markFail = rej; });
    this.ready.catch(() => {});
    const startup = setTimeout(() => markFail(err("timed_out", "the plugin child did not become ready in time")), o.startupTimeoutMs ?? plan.execution.startupTimeoutMs);
    createInterface({ input: this.proc.stdout! }).on("line", (line) => {
      let m: any;
      try { m = JSON.parse(line); } catch { return; }
      if (m.t === "ready") {
        clearTimeout(startup);
        if (m.protocol !== CHILD_PROTOCOL) markFail(err("output_invalid", `child protocol mismatch (got ${String(m.protocol)}, want ${CHILD_PROTOCOL})`));
        else markReady();
      } else if (m.t === "fatal") { this.fatal = { code: m.code, message: m.message }; markFail(err(m.code === "load_failed" ? "crashed" : "output_invalid", `the plugin failed to load: ${m.message}`)); }
      else if (m.t === "res") { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); clearTimeout(p.timer); m.ok ? p.resolve(m.result) : p.reject(err(m.error?.code ?? "plugin_error", m.error?.message ?? "error")); } }
      else if (m.t === "ev") this.onEvent(m.event);
      else if (m.t === "hook") this.callHook(m.name, m.args);
      else if (m.t === "log") { const l = this.ctx.deps?.logger as Record<string, ((a: string, b?: unknown) => void) | undefined> | undefined; try { l?.[m.level]?.(String(m.m), m.f); } catch { /* host logger の失敗は子に返さない */ } }
      else if (m.t === "started") this.startedOf(m.sid).res(m.value);
      else if (m.t === "call") void this.handleCall(m);
      else if (m.t === "call_abort") this.asks.get(m.cid)?.abort(m.reason);
    });
    this.proc.on("error", (e) => { this.exited = true; markFail(err("executable_missing", `cannot start the child: ${e.message}`)); this.settle(); });
    this.proc.on("close", (code, signal) => {
      this.exited = true; this.exitInfo = { code, signal };
      clearTimeout(startup);
      markFail(err("crashed", this.describeExit()));
      this.settle();
    });
  }

  describeExit(): string {
    const i = this.exitInfo;
    return `the plugin child exited unexpectedly (${i?.signal ? `signal ${i.signal}` : `code ${i?.code}`})${this.stderrTail ? `: ${this.stderrTail.trim().slice(-200)}` : ""}`;
  }
  private settle(): void {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err("crashed", this.describeExit())); }
    this.pending.clear();
    // 子が終わった: 取り消されていない問いは「run が終わった」で取り消し、子が起こした CLI も止める（plugin の代理を本体が引き取る）
    for (const [, a] of this.asks) a.abort(ASK_RUN_ENDED);
    this.asks.clear();
    this.killProcs();
    for (const [, s] of this.started) if (!s.done) s.res({ ok: false, code: "crashed", reason: this.describeExit() });
    this.onExit();
  }
  private killProcs(): void {
    for (const [, x] of this.procs) if (!x.killed) { x.killed = true; void x.p.kill().catch(() => undefined); }
  }
  get alive(): boolean { return !this.exited; }
  get pid(): number | undefined { return this.proc.pid; }

  private send(m: Record<string, unknown>): void {
    if (this.exited) return;
    try { this.proc.stdin!.write(JSON.stringify(m) + "\n"); } catch { /* 閉じ済み */ }
  }
  /** 子の SendReceipt.started の本体側の待ち。子が終われば crashed で決着する。 */
  startedOf(sid: number) {
    let s = this.started.get(sid);
    if (!s) {
      let res!: (v: SendStarted) => void;
      const p = new Promise<SendStarted>((r) => { res = r; });
      s = { p, res: (v) => { if (!s!.done) { s!.done = true; res(v); } }, done: false };
      this.started.set(sid, s);
    }
    return s;
  }

  private callHook(name: string, args: unknown[]): void {
    // 子が言う name は、本体が印を付けた関数の path だけ。own property だけを辿る。
    if (typeof name !== "string" || !this.ctx.hookPaths?.has(name) || !Array.isArray(args)) return;
    const { fn, self } = lookup(this.ctx.request, name);
    if (!fn) return;
    try { const r = fn.apply(self, args); if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch(() => undefined); } catch { /* hook の失敗は run を止めない */ }
  }

  /** fs: plan.dir・request.cwd の下。加えて、解決済みの実行 file の存在確認（exists だけ。Claude の claudePath の確認）。 */
  private fsCheck(p: unknown, content: boolean): string {
    const sc = this.ctx.scope;
    const r = checkedPath(p);
    // 検査した path（解決後）をそのまま使わせる。元の文字列は渡さない。
    if (r !== null && sc && sc.roots.some((root) => under(r, root))) return r;
    if (!content && r !== null && typeof p === "string" && this.execs.has(p)) return p;
    throw err("permission_denied", "fs: the path is outside what this run may use");
  }
  /** cli-adapter の CLI 名（manifest の値。子の申告ではない）を host の PATH で解く。 */
  private manifestCli(): string | null {
    const name = this.plan.manifest.entrypoint.cliName;
    return this.plan.kind === "cli-adapter" ? resolveCliName(name, this.childPath) : null;
  }
  private resolveAllowed(name: unknown): string {
    const cli = this.plan.manifest.entrypoint.cliName;
    if (typeof name !== "string" || !(name === cli || (this.o.allowedExecutables ?? []).includes(name))) throw err("permission_denied", "resolveExecutable: the name is not the manifest's cliName or an executable the host allows");
    return name;
  }
  /** cli.launch: cmd は host が解決した実行 file か cliName の解決結果、cwd は request.cwd の下、env は request.env を超えない。 */
  private launchCheck(cmd: unknown, args: unknown, opts: unknown): void {
    const sc = this.ctx.scope;
    const o = (opts ?? {}) as { cwd?: unknown; env?: unknown };
    const cli = this.manifestCli();
    if (typeof cmd !== "string" || !(this.execs.has(cmd) || (cli !== null && cmd === cli))) throw err("permission_denied", "cli.launch: the command was not resolved by the host or the plugin's cliName");
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw err("permission_denied", "cli.launch: bad args");
    if (!sc || !(underAny(o.cwd, sc.cwdRoots) || (typeof o.cwd === "string" && sc.cwdExact?.includes(o.cwd)))) throw err("permission_denied", "cli.launch: cwd is outside the run's cwd");
    if (o.env !== undefined) {
      if (typeof o.env !== "object" || o.env === null) throw err("permission_denied", "cli.launch: bad env");
      for (const [k, v] of Object.entries(o.env)) if (sc.envCap[k] !== v) throw err("permission_denied", `cli.launch: env ${k} is beyond the run's env`);
    }
  }

  /** deps.resolveExecutable が無い時の host 側の解決。Claude は既存の探し方（PATH → login shell）、他は PATH。 */
  private async hostResolve(name: string): Promise<string | null> {
    const env = { ...(this.o.parentEnv ?? process.env), ...(this.ctx.scope?.envCap ?? {}) };
    return name === "claude" ? findClaude(env) : resolveCliName(name, env.PATH);
  }

  /** 子からの問い（approval・credentials・fs・cli・resolveExecutable）を本体の deps へ渡し、答えを返す。 */
  private async handleCall(m: { cid: number; method: string; args: any[] }): Promise<void> {
    const d = this.ctx.deps;
    const sc = this.ctx.scope ?? { roots: [], cwdRoots: [], envCap: {}, profileRefs: [] };
    try {
      let result: unknown = null;
      switch (m.method) {
        case "approval": {
          if (!d) { result = { decision: "deny", reason: "no approval handler" }; break; }
          const ac = new AbortController();
          this.asks.set(m.cid, ac);
          if (this.exited) ac.abort(ASK_RUN_ENDED);
          try { result = await d.approval({ ...m.args[0], signal: ac.signal }); } finally { this.asks.delete(m.cid); }
          break;
        }
        case "credentials.resolve":
          if (typeof m.args[0] !== "string" || !sc.profileRefs.includes(m.args[0])) throw err("permission_denied", "credentials: only the profileRef of this run may be resolved");
          result = d ? await d.credentials.resolve(m.args[0]) : null; break;
        case "fs.readFile": result = await d!.fs.readFile(this.fsCheck(m.args[0], true)); break;
        case "fs.writeFile": await d!.fs.writeFile(this.fsCheck(m.args[0], true), m.args[1]); break;
        case "fs.exists": result = await d!.fs.exists(this.fsCheck(m.args[0], false)); break;
        case "resolveExecutable": {
          const name = this.resolveAllowed(m.args[0]);
          result = (d?.resolveExecutable ? await d.resolveExecutable(name) : await this.hostResolve(name)) ?? null;
          if (typeof result === "string") this.execs.add(result);
          break;
        }
        case "cli.launch": {
          this.launchCheck(m.args[0], m.args[1], m.args[2]);
          const proc = await d!.cli.launch(m.args[0], m.args[1], m.args[2]);
          const id = ++this.cliSeq;
          const x = { p: proc, killed: false };
          this.procs.set(id, x);
          if (this.exited || this.stopping) { x.killed = true; void proc.kill().catch(() => undefined); throw err("run_closed", "the plugin child is gone"); }
          void (async () => { try { for await (const data of proc.stdout) this.send({ op: "cliout", id, data }); } catch { /* 終わり */ } this.send({ op: "cliend", id }); })();
          proc.exited.then((code) => this.send({ op: "cliexit", id, code }), () => this.send({ op: "cliexit", id, code: -1 }));
          result = { id };
          break;
        }
        case "cli.write": await this.procs.get(m.args[0])?.p.write(m.args[1]); break;
        case "cli.kill": { const x = this.procs.get(m.args[0]); if (x && !x.killed) { x.killed = true; await x.p.kill(); } break; }
        default: throw err("plugin_error", `unknown call ${m.method}`);
      }
      this.send({ op: "callres", cid: m.cid, ok: true, result: result ?? null });
    } catch (e) {
      this.send({ op: "callres", cid: m.cid, ok: false, error: { code: (e as { code?: string }).code ?? "plugin_error", message: String((e as Error).message ?? e) } });
    }
  }

  request(op: string, body: Record<string, unknown> = {}): Promise<any> {
    if (this.exited) return Promise.reject(err("crashed", this.describeExit()));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(err("timed_out", `the plugin child did not answer ${op} in time`)); }, this.o.requestTimeoutMs ?? 30_000);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin!.write(JSON.stringify({ id, op, ...body }) + "\n");
    });
  }

  /** 子を確実に止める。close を頼み、待ち、SIGTERM、SIGKILL の順。process group ごと。 */
  async stop(): Promise<void> {
    this.stopping = true;
    const grace = this.o.closeGraceMs ?? 2000;
    if (!this.exited) { try { this.proc.stdin!.end(); } catch { /* 閉じ済み */ } }
    const waitExit = async (ms: number) => { const t = Date.now() + ms; while (!this.exited && Date.now() < t) await sleep(10); };
    await waitExit(grace);
    if (!this.exited) { killGroup(this.proc, "SIGTERM"); await waitExit(grace); }
    if (!this.exited || isGroupAlive(this.proc.pid)) { killGroup(this.proc, "SIGKILL"); await waitExit(grace); }
    this.killProcs();
  }
  /** plugin に close を頼み、返事（または上限）の後に子を止める。 */
  async closeGracefully(): Promise<void> {
    this.stopping = true;
    if (!this.exited) {
      const grace = this.o.closeGraceMs ?? 2000;
      await Promise.race([this.request("close").catch(() => undefined), sleep(grace)]);
    }
    await this.stop();
  }
}

const endEvent = (code: RunErrorCode, message: string, outcome: "error" | "cancelled" = "error"): RunEnd => ({
  kind: "run_end", decidedBeforeStop: outcome === "error" ? true : undefined,
  result: outcome === "error" ? { outcome, error: { code, message } } : { outcome, reason: message },
});

class EventQueue {
  private q: RuntimeEvent[] = [];
  private waiter?: () => void;
  ended = false;
  push(e: RuntimeEvent): void { if (this.ended) return; this.q.push(e); if (e.kind === "run_end") this.ended = true; this.waiter?.(); }
  async *iterate(): AsyncGenerator<RuntimeEvent> {
    for (;;) {
      const e = this.q.shift();
      if (e) { yield e; if (e.kind === "run_end") return; continue; }
      await new Promise<void>((r) => { this.waiter = r; });
      this.waiter = undefined;
    }
  }
}

const NO_CAPS: HandleCapabilities = { interrupt: false, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false };
const capsFromManifest = (plan: LaunchPlan): HandleCapabilities => ({ ...NO_CAPS, interrupt: plan.manifest.capabilities.interrupt, resume: plan.manifest.capabilities.resume });

/** 起動計画から AgentInstance を作る。probe・start ごとに子を 1 本起こし、終われば止める。契約の全項目（deps・hooks・providerOptions の callback を含む）を子越しに写す。 */
export function createManagedInstance(plan: LaunchPlan, o: ManagedOptions = {}): AgentInstance {
  return {
    async probe(host: ProbeHost): Promise<ProbeResult> {
      const hostEnv = Object.fromEntries(Object.entries(host.env ?? {}).filter(([, v]) => v !== undefined)) as Record<string, string>;
      const c = new Child(plan, o, { deps: o.deps, scope: { roots: [plan.dir], cwdRoots: [plan.dir, ...(hostEnv.HOME ? [hostEnv.HOME] : [])], cwdExact: ["/"], envCap: hostEnv, profileRefs: [] } });
      try {
        await c.ready;
        const env = hostEnv;
        return (await c.request("probe", { host: { platform: host.platform, env } })) as ProbeResult;
      } catch (e) {
        const x = e as Error & { code?: RunErrorCode };
        return { available: false, code: (x.code as RunErrorCode) ?? "crashed", reason: x.message };
      } finally { await c.stop(); }
    },
    start(request: RunRequest, signal: AbortSignal): AgentHandle {
      const queue = new EventQueue();
      const hookPaths = new Set<string>();
      const scope: Scope = { roots: [plan.dir, request.cwd], cwdRoots: [request.cwd], envCap: request.env ?? {}, profileRefs: [request.profileRef] };
      const c = new Child(plan, o, { deps: o.deps, request, requestEnv: request.env, hookPaths, scope });
      let closed = false;
      c.onEvent = (e) => queue.push(e);
      c.onExit = () => { if (!queue.ended) queue.push(closed ? endEvent("crashed", "closed", "cancelled") : endEvent("crashed", c.describeExit())); };
      // request の全項目を渡す。callback（hooks・providerOptions の関数）は印にして、子から呼び返す。env は子の env に足し、request にも残す。
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(request)) if (v !== undefined) body[k] = k === "hooks" || k === "providerOptions" ? stripFunctions(v, k, hookPaths) : v;
      const started = c.ready.then(() => c.request("start", { request: body })).then((r) => r?.capabilities as HandleCapabilities | undefined);
      started.catch((e: Error & { code?: RunErrorCode }) => { if (!queue.ended) queue.push(endEvent((e.code as RunErrorCode) ?? "crashed", e.message)); void c.stop(); });
      let closing: Promise<void> | undefined;
      const close = () => closing ??= (async () => { closed = true; await started.catch(() => undefined); await c.closeGracefully(); queue.push(endEvent("crashed", "closed", "cancelled")); })();
      if (signal.aborted) void close(); else signal.addEventListener("abort", () => void close(), { once: true });
      const call = async (op: string, extra: Record<string, unknown> = {}) => { await started; return c.request(op, extra); };
      const caps: HandleCapabilities = { ...(o.capabilities ?? capsFromManifest(plan)) };
      // 能力は host（manifest と o.capabilities）が決める。子の返事と食い違う時は警告の log だけ（置き換えない）。
      void started.then((x) => {
        const bad = Object.keys(caps).filter((k) => x && JSON.stringify((x as Record<string, unknown>)[k]) !== JSON.stringify((caps as Record<string, unknown>)[k]));
        if (bad.length) { try { o.deps?.logger?.warn("plugin child reported capabilities that differ from the host's; the host's values are used", { plugin: plan.pluginId, fields: bad }); } catch { /* log の失敗は無視 */ } }
      }).catch(() => {});
      return {
        capabilities: caps,
        events: queue.iterate(),
        async send(input: RunInput): Promise<SendReceipt> {
          try {
            const r = (await call("send", { input })) as SendReceipt & { started?: unknown };
            if (r.accepted && typeof r.started === "number") return { ...r, started: c.startedOf(r.started).p };
            return r as SendReceipt;
          }
          catch (e) { const x = e as Error & { code?: RunErrorCode }; return { accepted: false, code: (x.code as RunErrorCode) ?? "crashed", reason: x.message }; }
        },
        async interrupt() { try { await call("interrupt"); } catch (e) { throw toRuntimeError(e); } },
        async setModel(modelValue: string | null) { try { await call("setModel", { modelValue }); } catch (e) { throw toRuntimeError(e); } },
        async setPermissionMode(mode: string) { try { await call("setPermissionMode", { mode }); } catch (e) { throw toRuntimeError(e); } },
        close,
      };
    },
  };
}

/** AgentPlugin の形（registry・包みにそのまま載る）。create(deps) の deps が子からの問いの行き先になる。 */
export function createManagedPlugin(plan: LaunchPlan, manifest: AgentManifest, o: ManagedOptions = {}): AgentPlugin {
  return { manifest, create: (deps) => createManagedInstance(plan, { ...o, deps }) };
}
