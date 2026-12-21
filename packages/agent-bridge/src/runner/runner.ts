/**
 * 管理下の実行子（#82）。パックの entrypoint を子 process でだけ読み込み、既存の契約（probe / start → events・send・interrupt・close）を写す。
 * 子の異常終了・応答なし・互換性の不一致は、理由つきの error と run_end にして本体を落とさない。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { AgentHandle, AgentInstance, HandleCapabilities, ProbeHost, ProbeResult, RunInput, RunRequest, SendReceipt } from "../runtime/contract.ts";
import type { RunEnd, RuntimeEvent } from "../runtime/events.ts";
import type { RunErrorCode } from "../runtime/errors.ts";
import { AgentRuntimeError } from "../runtime/errors.ts";
import { isGroupAlive, killGroup } from "../runtime/process/index.ts";
import type { LaunchPlan } from "./loader.ts";

export const CHILD_PROTOCOL = 1;
const HOST_SCRIPT = fileURLToPath(new URL("./child-host.mjs", import.meta.url));
/** 子へ渡してよい env（名前の許可リスト）。取得の資格・npm token・~/.config は渡さない（HOME も渡さない）。 */
export const CHILD_ENV_ALLOW = ["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR"] as const;

export function buildChildEnv(plan: Pick<LaunchPlan, "pluginId" | "version" | "execution">, parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of CHILD_ENV_ALLOW) if (parent[k] !== undefined) env[k] = parent[k]!;
  env.BANTOU_PLUGIN_ID = plan.pluginId;
  env.BANTOU_PLUGIN_VERSION = plan.version;
  env.BANTOU_EXEC_SETTINGS = JSON.stringify(plan.execution.settings);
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
};

type Pending = { resolve(v: unknown): void; reject(e: Error & { code?: string }): void; timer: ReturnType<typeof setTimeout> };
const err = (code: string, message: string) => Object.assign(new Error(message), { code });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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

  constructor(private readonly plan: LaunchPlan, private readonly o: ManagedOptions) {
    this.proc = spawn(o.execPath ?? process.execPath, [HOST_SCRIPT, plan.kind, plan.entry], {
      cwd: plan.dir, env: buildChildEnv(plan, o.parentEnv), stdio: ["pipe", "pipe", "pipe"], detached: true,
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
    this.onExit();
  }
  get alive(): boolean { return !this.exited; }
  get pid(): number | undefined { return this.proc.pid; }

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
    const grace = this.o.closeGraceMs ?? 2000;
    if (!this.exited) { try { this.proc.stdin!.end(); } catch { /* 閉じ済み */ } }
    const waitExit = async (ms: number) => { const t = Date.now() + ms; while (!this.exited && Date.now() < t) await sleep(10); };
    await waitExit(grace);
    if (!this.exited) { killGroup(this.proc, "SIGTERM"); await waitExit(grace); }
    if (!this.exited || isGroupAlive(this.proc.pid)) { killGroup(this.proc, "SIGKILL"); await waitExit(grace); }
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

const SAFE_REQUEST_KEYS = ["mode", "cwd", "modelValue", "instructions", "permissionPolicy", "resumeRef", "newSessionId", "timeoutMs", "input"] as const;
const NO_CAPS: HandleCapabilities = { interrupt: false, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false };

/** 起動計画から AgentInstance を作る。probe・start ごとに子を 1 本起こし、終われば止める。 */
export function createManagedInstance(plan: LaunchPlan, o: ManagedOptions = {}): AgentInstance {
  return {
    async probe(host: ProbeHost): Promise<ProbeResult> {
      const c = new Child(plan, o);
      try {
        await c.ready;
        return (await c.request("probe", { host: { platform: host.platform } })) as ProbeResult;
      } catch (e) {
        const x = e as Error & { code?: RunErrorCode };
        return { available: false, code: (x.code as RunErrorCode) ?? "crashed", reason: x.message };
      } finally { await c.stop(); }
    },
    start(request: RunRequest, signal: AbortSignal): AgentHandle {
      const queue = new EventQueue();
      const c = new Child(plan, o);
      let closed = false;
      c.onEvent = (e) => queue.push(e);
      c.onExit = () => { if (!queue.ended) queue.push(closed ? endEvent("crashed", "closed", "cancelled") : endEvent("crashed", c.describeExit())); };
      const body: Record<string, unknown> = {};
      for (const k of SAFE_REQUEST_KEYS) if (request[k] !== undefined) body[k] = request[k];
      const started = c.ready.then(() => c.request("start", { request: body })).then((r) => (r?.capabilities as HandleCapabilities) ?? NO_CAPS);
      started.catch((e: Error & { code?: RunErrorCode }) => { if (!queue.ended) queue.push(endEvent((e.code as RunErrorCode) ?? "crashed", e.message)); void c.stop(); });
      const close = async () => { closed = true; await c.stop(); queue.push(endEvent("crashed", "closed", "cancelled")); };
      signal.addEventListener("abort", () => void close(), { once: true });
      const call = async (op: string, extra: Record<string, unknown> = {}) => { await started; return c.request(op, extra); };
      const caps: HandleCapabilities = { ...NO_CAPS };
      void started.then((x) => Object.assign(caps, x)).catch(() => {});
      return {
        capabilities: caps,
        events: queue.iterate(),
        async send(input: RunInput): Promise<SendReceipt> {
          try { return (await call("send", { input })) as SendReceipt; }
          catch (e) { const x = e as Error & { code?: RunErrorCode }; return { accepted: false, code: (x.code as RunErrorCode) ?? "crashed", reason: x.message }; }
        },
        async interrupt() { try { await call("interrupt"); } catch (e) { const x = e as Error & { code?: string }; throw new AgentRuntimeError(x.code === "not_running" ? "not_running" : "plugin_error", x.message); } },
        async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported by the managed runner"); },
        async setPermissionMode() { throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported by the managed runner"); },
        close,
      };
    },
  };
}
