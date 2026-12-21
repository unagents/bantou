/** 契約 test 用のダミー 3 種（CLI 型・in-process SDK 型・native SDK 型）と、test 用の deps。本番の入口からは読まない。 */
import { AgentRuntimeError } from "../../src/run-errors.ts";
import type { AgentDeps, AgentHandle, AgentInstance, AgentPlugin, HandleCapabilities, RunInput, RunRequest, SendReceipt } from "../../src/run-contract.ts";
import type { RuntimeEvent } from "../../src/run-events.ts";
import type { AgentManifest, AgentTransport } from "../../src/agent-manifest.ts";

export function testDeps(): AgentDeps {
  const noop = () => undefined;
  return {
    fs: { readFile: async () => "", writeFile: async () => undefined, exists: async () => false },
    cli: { launch: async () => { throw new Error("not used"); } },
    logger: { debug: noop, info: noop, warn: noop, error: noop },
    credentials: { resolve: async () => null },
    approval: async () => ({ decision: "deny" }),
  };
}

export function dummyManifest(id: string, transport: AgentTransport): AgentManifest {
  return {
    schemaVersion: 1, id, label: id, transport,
    capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: false, usage: false },
    catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] },
  };
}

export const dummyCapabilities: HandleCapabilities = { interrupt: true, setModel: false, setPermissionMode: "next_turn", steer: false, images: true, contextUsage: false, resume: true };

/** 素直な handle: input を受けて text を 1 つ返し、turn_end と run_end を出す。 */
function simpleHandle(req: RunRequest, signal: AbortSignal, deps: AgentDeps): AgentHandle {
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const push = (e: RuntimeEvent) => { q.push(e); wake?.(); wake = null; };
  // "hold..." の発言は turn が終わらない（interrupt の test 用）
  let inTurn = false;
  const reply = (input: RunInput) => {
    // 添付は path と image を notice で知らせる（test が見る）
    if (input.attachments?.length) push({ kind: "notice", level: "info", code: "attachments", text: input.attachments.map((a) => `${a.ref.id}|${a.path}|${a.image}`).join(",") });
    push({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: `echo:${input.text}` });
    if (input.text.startsWith("hold")) { inTurn = true; return; }
    push({ kind: "turn_end", result: "success" });
  };
  let permissionMode = req.permissionPolicy.mode;
  // 許可の問いは問いごとの AbortController を持ち、run の終了（close・abort）で abort する（plugin の責任）。
  const asks = new Set<AbortController>();
  const abortAsks = () => { for (const a of asks) a.abort(); asks.clear(); };
  // "ask:question:..." = 問い（kind: question）、"ask:plan:..." = plan、他は permission。答えは notice(approval) に JSON で出す。
  const ask = (text: string) => {
    const ac = new AbortController();
    asks.add(ac);
    const kind = text.startsWith("ask:question:") ? "question" : text.startsWith("ask:plan:") ? "plan" : undefined;
    void deps.approval({ askId: `ask-${asks.size}`, toolName: "Bash", input: { text }, mode: req.mode, signal: ac.signal, ...(kind ? { kind } : {}), suggestions: [{ rule: "Bash" }] })
      .then((d) => { if (!closed) push({ kind: "notice", level: "info", code: "approval", text: JSON.stringify(d) }); }, () => undefined)
      .finally(() => asks.delete(ac));
  };
  // 子の起動は遅れてよい。起きた時に run が終わっていたら、plugin が自分で止める（host へは知らせない）。
  let child: { kill(): Promise<void> } | null = null;
  const killChild = () => { const c = child; child = null; void c?.kill().catch(() => undefined); };
  if (req.mode === "worker") {
    void deps.cli.launch("dummy", [], { cwd: req.cwd }).then((proc) => {
      if (closed) { void proc.kill().catch(() => undefined); return; }
      child = proc;
      req.hooks?.onSpawn?.({ pid: 4242, pgid: 4242 });
    }, () => undefined);
  }
  if (req.mode === "interactive") push({ kind: "provider_session", id: req.resumeRef ?? "dummy-session", prev: null });
  if (req.mode === "interactive") push({ kind: "status", state: "idle" }); // 起動が済んだ（ready）
  if (req.mode === "worker") { reply(req.input); if (req.input.text.startsWith("ask:")) ask(req.input.text); }
  if (req.mode === "worker") {
    req.hooks?.onRawLine?.("raw");
    req.hooks?.onExit?.();
    push({ kind: "run_end", result: { outcome: "ok", finalText: `echo:${req.input.text}`, providerSessionId: "dummy-session" } });
    closed = true; // 終端を出した。この後に子が起きたら止める
  }
  signal.addEventListener("abort", () => { closed = true; abortAsks(); killChild(); wake?.(); }, { once: true });
  return {
    capabilities: dummyCapabilities,
    events: (async function* () {
      while (true) {
        const e = q.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send(i): Promise<SendReceipt> {
      if (closed) return { accepted: false, code: "crashed", reason: "closed" };
      reply(i); if (i.text.startsWith("ask:")) ask(i.text);
      return { accepted: true, queued: false };
    },
    async interrupt() {
      if (!inTurn) throw new AgentRuntimeError("not_running", "no turn to interrupt");
      inTurn = false; push({ kind: "turn_end", result: "interrupted" });
    },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported"); },
    // 次の turn から効く（効いた値は次の応答の notice に出す）
    async setPermissionMode(mode) { permissionMode = mode; push({ kind: "status", state: "idle", permissionMode }); },
    async close() { closed = true; abortAsks(); killChild(); wake?.(); },
  };
}

function plugin(id: string, transport: AgentTransport, wrap: (h: AgentHandle) => AgentHandle = (h) => h): AgentPlugin {
  return {
    manifest: dummyManifest(id, transport),
    create(deps): AgentInstance {
      return { probe: async () => ({ available: true, version: "0" }), start: (req, signal) => wrap(simpleHandle(req, signal, deps)) };
    },
  };
}

export const dummyCli = (): AgentPlugin => plugin("dummy-cli", "cli");
/** SDK 型: 権限 mode の変更に未対応（capabilities は false、操作は unsupported_operation）。 */
export const dummySdk = (): AgentPlugin =>
  plugin("dummy-sdk", "sdk", (h) => ({
    ...h,
    capabilities: { ...dummyCapabilities, setPermissionMode: false },
    setPermissionMode: async () => { throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported"); },
  }));
/** 後で始まる型（JAI 型）: accepted はすぐ返し、started は少し後に ok:true で決着する。 */
export const dummyLateStart = (): AgentPlugin =>
  plugin("dummy-late", "cli", (h) => ({
    ...h,
    async send(i) {
      const r = await h.send(i);
      return r.accepted ? { ...r, started: new Promise<{ ok: true }>((res) => setTimeout(() => res({ ok: true }), 15)) } : r;
    },
  }));
/** 始まらない型: accepted の後、started が ok:false で決着する。plugin が notice（turn_start_failed）と status: idle を出す。 */
export const dummyNeverStart = (): AgentPlugin =>
  plugin("dummy-never", "cli", (h) => {
    const q: RuntimeEvent[] = [];
    let wake: (() => void) | null = null;
    return {
      ...h,
      events: (async function* () {
        const it = h.events[Symbol.asyncIterator]();
        let pending = it.next();
        while (true) {
          if (q.length) { yield q.shift()!; continue; }
          const r = await Promise.race([pending, new Promise<"w">((res) => { wake = () => res("w"); })]);
          if (r === "w") continue;
          if (r.done) return;
          pending = it.next();
          yield r.value;
          if (r.value.kind === "run_end") return;
        }
      })(),
      async send(i) {
        const r = await h.send(i);
        if (!r.accepted) return r;
        const started = new Promise<{ ok: false; code: "crashed"; reason: string }>((res) => setTimeout(() => {
          q.push({ kind: "notice", level: "error", code: "turn_start_failed", text: "turn did not start" }, { kind: "status", state: "idle" });
          wake?.();
          res({ ok: false, code: "crashed", reason: "turn did not start" });
        }, 10));
        return { ...r, started };
      },
    };
  });
/** native SDK 型: close が非同期で遅く、plugin が終端を出し忘れ・二重に出す、悪い実装でも runtime の包みが守る事を見る。 */
export const dummyNative = (): AgentPlugin =>
  plugin("dummy-native", "native-sdk", (h) => ({
    ...h,
    events: (async function* () {
      for await (const e of h.events) {
        yield e;
        if (e.kind === "run_end") { yield e; yield { kind: "notice", level: "info", code: "late", text: "after end" }; }
      }
    })(),
    close: async () => { await new Promise((r) => setTimeout(r, 5)); await h.close(); },
  }));

export type MisbehaviorStats = { closes: number; iteratorReturns: number; pulled: number; sends: number };
export type Misbehavior = "burst" | "slow" | "throw" | "close-hang" | "send-throw" | "interrupt-throw" | "create-throw" | "probe-throw" | "probe-throw-sync";
const note = (i: number): RuntimeEvent => ({ kind: "notice", level: "info", code: "n", text: String(i) });

/**
 * 悪い plugin のダミー。burst = 1 回の読みで大量に溜まる、slow = 遅く出す、throw = event の途中で例外、
 * close-hang = close が返らない（events も止まる）、*-throw = 各操作が例外。stats で呼ばれた回数を見る。
 */
export function misbehavingPlugin(id: string, kind: Misbehavior, opts: { count?: number; withEnd?: boolean } = {}): { plugin: AgentPlugin; stats: MisbehaviorStats } {
  const stats: MisbehaviorStats = { closes: 0, iteratorReturns: 0, pulled: 0, sends: 0 };
  const count = opts.count ?? 5;
  const withEnd = opts.withEnd ?? true;
  const end: RuntimeEvent = { kind: "run_end", result: { outcome: "ok" } };
  const events = (): AsyncIterable<RuntimeEvent> => ({
    [Symbol.asyncIterator]() {
      let i = 0, ended = false;
      return {
        async next() {
          stats.pulled++;
          if (ended) return { value: undefined, done: true };
          if (kind === "close-hang") return new Promise<IteratorResult<RuntimeEvent>>(() => undefined);
          if (kind === "slow") await new Promise((r) => setTimeout(r, 3));
          if (i < count) return { value: note(i++), done: false };
          if (kind === "throw") throw new Error("plugin boom");
          ended = true;
          return withEnd ? { value: end, done: false } : { value: undefined, done: true };
        },
        async return() { stats.iteratorReturns++; ended = true; return { value: undefined, done: true }; },
      };
    },
  });
  const handle = (): AgentHandle => ({
    capabilities: dummyCapabilities,
    events: events(),
    async send() { stats.sends++; if (kind === "send-throw") throw new Error("send boom"); return { accepted: true, queued: false }; },
    async interrupt() { if (kind === "interrupt-throw") throw new Error("interrupt boom"); },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported"); },
    async setPermissionMode() { throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported"); },
    close() { stats.closes++; return kind === "close-hang" ? new Promise<void>(() => undefined) : Promise.resolve(); },
  });
  const plugin: AgentPlugin = {
    manifest: dummyManifest(id, "cli"),
    create() {
      if (kind === "create-throw") throw new Error("create boom");
      return {
        probe: kind === "probe-throw-sync" ? ((() => { throw new Error("probe boom"); }) as AgentInstance["probe"]) : async () => { if (kind === "probe-throw") throw new Error("probe boom"); return { available: true }; },
        start: () => handle(),
      };
    },
  };
  return { plugin, stats };
}
