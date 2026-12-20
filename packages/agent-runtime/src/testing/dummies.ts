/** 契約 test 用のダミー 3 種（CLI 型・in-process SDK 型・native SDK 型）と、test 用の deps。本番の入口からは読まない。 */
import { AgentRuntimeError } from "../errors.ts";
import type { AgentDeps, AgentHandle, AgentInstance, AgentPlugin, RunRequest } from "../contract.ts";
import type { RuntimeEvent } from "../events.ts";
import type { AgentManifest, AgentTransport } from "../manifest.ts";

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

/** 素直な handle: input を受けて text を 1 つ返し、turn_end と run_end を出す。 */
function simpleHandle(req: RunRequest, signal: AbortSignal): AgentHandle {
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const push = (e: RuntimeEvent) => { q.push(e); wake?.(); wake = null; };
  const reply = (text: string) => {
    push({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: `echo:${text}` });
    push({ kind: "turn_end", result: "success" });
  };
  reply(req.input.text);
  if (req.mode === "worker") {
    req.hooks?.onSpawn?.({ pid: 4242, pgid: 4242 });
    req.hooks?.onRawLine?.("raw");
    req.hooks?.onExit?.();
    push({ kind: "run_end", result: { outcome: "ok", finalText: `echo:${req.input.text}`, providerSessionId: "dummy-session" } });
  }
  signal.addEventListener("abort", () => { closed = true; wake?.(); }, { once: true });
  return {
    events: (async function* () {
      while (true) {
        const e = q.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send(i) { reply(i.text); },
    async interrupt() { push({ kind: "turn_end", result: "interrupted" }); },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported"); },
    async close() { closed = true; wake?.(); },
  };
}

function plugin(id: string, transport: AgentTransport, wrap: (h: AgentHandle) => AgentHandle = (h) => h): AgentPlugin {
  return {
    manifest: dummyManifest(id, transport),
    create(): AgentInstance {
      return { probe: async () => ({ available: true, version: "0" }), start: (req, signal) => wrap(simpleHandle(req, signal)) };
    },
  };
}

export const dummyCli = (): AgentPlugin => plugin("dummy-cli", "cli");
export const dummySdk = (): AgentPlugin => plugin("dummy-sdk", "sdk");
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
