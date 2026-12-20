/**
 * 手で答える偽の app-server（process を起こさない。CodexInteractiveDeps.driverFactory に渡す）。
 * 相手の答え・知らせ・落ちる所を、test が 1 つずつ決める。待ちは時間でなく、event loop を回して落ち着いた所で読む（settle）。
 */
import type { CodexAppServerDriver, CodexAppServerDriverOptions, CodexAppServerExit, RpcResult } from "../../../../src/plugins/codex/app-server-driver.ts";
import { startInteractive, type CodexInteractiveDeps } from "../../../../src/plugins/codex/interactive.ts";
import { guardHandle, type RunRequest, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";

export const OWN = "th-1";
export const CHILD = "th-child";
const realImmediate = setImmediate;
export const settle = async (turns = 12): Promise<void> => { for (let i = 0; i < turns; i++) await new Promise<void>((r) => realImmediate(r)); };

export type Call = {
  /** 発言なら "start:文"・"steer:文"、中断なら "interrupt:turn の id" */
  name: string;
  params: any;
  answered: boolean;
  ok(result?: unknown): void;
  refuse(code?: number, message?: string): void;
  timeout(): void;
};
export type Proc = {
  calls: Call[];
  names(): string[];
  call(name: string): Call;
  notify(method: string, params: unknown): void;
  started(id: string, thread?: string | null): void;
  completed(id: string, thread?: string | null, status?: string): void;
  text(id: string, text: string, thread?: string): void;
  tool(id: string, phase: "started" | "completed", thread?: string): void;
  ask(thread?: string): Promise<unknown>;
  crash(): void;
  stopped: boolean;
};

/** prepare = n 番目の process の initialize・thread の答え（既定はすぐ ok）。hold なら release まで答えない */
export function manualCodex(o: { prepare?: (n: number) => "ok" | "error" | "hold" } = {}) {
  const procs: Proc[] = [];
  const held: (() => void)[] = [];
  const factory = (d: CodexAppServerDriverOptions): CodexAppServerDriver => {
    let exited: CodexAppServerExit | null = null;
    const open = new Set<(r: RpcResult<any>) => void>();
    const n = procs.length + 1;
    const how = o.prepare?.(n) ?? "ok";
    const answer = (r: RpcResult<any>) => new Promise<RpcResult<any>>((res) => {
      if (exited) return res({ ok: false, kind: "exited", method: "x" });
      open.add(res);
      const go = () => { open.delete(res); res(r); };
      if (how === "hold") held.push(go); else realImmediate(go);
    });
    const exit = (code: number | null) => {
      if (exited) return;
      exited = { code, signal: null };
      for (const r of open) r({ ok: false, kind: "exited", method: "x" });
      open.clear();
      d.onExit?.(exited);
    };
    const withThread = (thread: string | null | undefined) => (thread === null ? {} : { threadId: thread ?? OWN });
    const p: Proc = {
      calls: [], stopped: false,
      names: () => p.calls.map((c) => c.name),
      call(name) {
        const c = p.calls.find((x) => x.name === name && !x.answered);
        if (!c) throw new Error(`届いていない: ${name}（届いた物: ${p.names().join(", ")}）`);
        return c;
      },
      notify: (method, params) => { if (!exited) d.onNotification?.({ method, params } as any); },
      started: (id, thread) => p.notify("turn/started", { ...withThread(thread), turn: { id, status: "inProgress", items: [] } }),
      completed: (id, thread, status = "completed") => p.notify("turn/completed", { ...withThread(thread), turn: { id, status, items: [] } }),
      text: (id, text, thread = OWN) => p.notify("item/completed", { threadId: thread, turnId: "x", item: { type: "agentMessage", id, text } }),
      tool: (id, phase, thread = OWN) => p.notify(`item/${phase}`, { threadId: thread, turnId: "x", item: { type: "commandExecution", id, command: "ls", cwd: "/tmp", status: phase === "started" ? "inProgress" : "completed", exitCode: 0, aggregatedOutput: "out" } }),
      ask: async (thread = OWN) => d.onServerRequest?.({ id: "a1", method: "item/commandExecution/requestApproval", params: { threadId: thread, itemId: "i1", command: "ls", cwd: "/tmp" }, signal: new AbortController().signal }),
      crash: () => exit(1),
    };
    procs.push(p);
    const call = (name: string, params: unknown) => new Promise<RpcResult<any>>((res) => {
      if (exited) return res({ ok: false, kind: "exited", method: name });
      open.add(res);
      const done = (r: RpcResult<any>) => { c.answered = true; open.delete(res); res(r); };
      const c: Call = {
        name, params, answered: false,
        ok: (result = {}) => done({ ok: true, result }),
        refuse: (code = -32600, message = "no active turn") => done({ ok: false, kind: "error", method: name, error: { code, message } }),
        timeout: () => done({ ok: false, kind: "timeout", method: name }),
      };
      p.calls.push(c);
    });
    const text = (a: any) => a.input.map((x: any) => x.text ?? x.type).join();
    const prepared = (result: unknown): Promise<RpcResult<any>> => answer(how === "error" ? { ok: false, kind: "error", method: "initialize", error: { code: -32000, message: "bad config" } } : { ok: true, result });
    return {
      pid: 700_000 + n, get exited() { return exited; }, pendingCount: 0, incomingCount: 0,
      request: () => prepared({}), notify: () => true,
      initialize: () => prepared({}),
      threadStart: () => prepared({ thread: { id: OWN } }),
      threadResume: () => prepared({ thread: { id: OWN, turns: [] } }),
      turnStart: (a: any) => call(`start:${text(a)}`, a),
      turnSteer: (a: any) => call(`steer:${text(a)}`, a),
      turnInterrupt: (a: any) => call(`interrupt:${a.turnId}`, a),
      stop: async () => { p.stopped = true; exit(0); return exited!; },
    } as unknown as CodexAppServerDriver;
  };
  return { procs, factory, release: () => { for (const f of held.splice(0)) f(); } };
}

/** 対話の run を偽の app-server で起こし、出た event を集める。guard = Center と同じ包みを通す */
export async function openRun(o: Parameters<typeof manualCodex>[0] = {}, over: { deps?: Partial<CodexInteractiveDeps>; request?: Partial<RunRequest>; guard?: boolean } = {}) {
  const f = manualCodex(o);
  const req: RunRequest = { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, ...over.request };
  const signal = new AbortController().signal;
  const raw = startInteractive({ approval: async () => ({ decision: "deny" }), codexPath: "codex", driverFactory: f.factory, ...over.deps }, req, signal);
  const h = over.guard ? guardHandle(raw, signal, { sendTimeoutMs: req.sendTimeoutMs }) : raw;
  const seen: RuntimeEvent[] = [];
  void (async () => { for await (const e of h.events) seen.push(e); })();
  await settle();
  const states = () => seen.flatMap((e) => (e.kind === "status" ? [e.state] : []));
  const notices = () => seen.flatMap((e) => (e.kind === "notice" ? [`${e.level} ${e.code}: ${e.text}`] : []));
  /** 発言を 1 つ送り、turn の id まで決めて作業中にする */
  const working = async (text = "zero", id = "tu-0") => {
    const r = h.send({ text }); await settle();
    const p = f.procs.at(-1)!;
    p.call(`start:${text}`).ok({ turn: { id } }); p.started(id); await settle();
    await r;
    return p;
  };
  return { f, h, seen, states, notices, working, get p() { return f.procs.at(-1)!; } };
}
/** 偽の時計の下で閉じる（包みの close は 0 ms の timer を待つので、進めながら待つ） */
export async function closeWith(tick: (ms: number) => void, h: { close(): Promise<void> }): Promise<void> {
  let done = false;
  const p = h.close().finally(() => { done = true; });
  while (!done) { tick(10); await settle(1); }
  await p;
}
/** 受け取りを、まだ返っていなければ "待ち"、渡せたら "渡した"、断りなら理由の文にする */
export function watch(p: Promise<any>) {
  const o: { r: string; started?: string } = { r: "待ち" };
  p.then((r) => {
    o.r = r.accepted ? "渡した" : r.reason;
    void r.started?.then((s: any) => { o.started = s.ok ? "始まった" : s.reason; });
  }, (e) => { o.r = `${e.code}: ${e.message}`; });
  return o;
}
