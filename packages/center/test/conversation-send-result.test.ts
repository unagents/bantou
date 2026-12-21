/** 送れなかった発言の種類（中断で取りやめた / 動いているが渡せなかった / 動いていない）が、会話の管理から sendMessage の結果まで届く事。 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, type ExecutionResult } from "graphql";
import type { AgentInstance, RuntimeEvent, SendReceipt } from "@agent-hand/bantou-agent-bridge/runtime";
import { guardHandle } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentConversation } from "../src/conversation/agent-conversation.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { buildSchema } from "../src/graphql/schema.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-send-result-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const schema = buildSchema();

/** 発言に receipt で答える偽の plugin（Center と同じ包みを通す）の会話へ、sendMessage を 1 回送る */
async function sendOnce(receipt: () => Promise<SendReceipt>, stopFirst = false) {
  let end: () => void = () => undefined;
  const closed = new Promise<void>((r) => { end = r; });
  const agent = { start: (_req: unknown, signal: AbortSignal) => guardHandle({
    capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
    events: (async function* (): AsyncGenerator<RuntimeEvent> { yield { kind: "status", state: "idle" }; await closed; yield { kind: "run_end", result: { outcome: "cancelled", durationMs: 0 } }; })(),
    send: receipt, interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined, close: async () => end(),
  }, signal) } as unknown as AgentInstance;
  const budget = createBufferBudget({ epoch: "ep" });
  const hub = createConversationHub({ budget });
  const s = createAgentConversation({
    session: "s", hub, budget, guard: createProcessGuard({ lockPath: (x) => lockFileIn(join(ROOT, x)) }), agent: () => agent,
    request: { cwd: ROOT, profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" } },
  });
  assert.equal((await s.start()).ok, true);
  if (stopFirst) await s.stop();
  const ctx = { services: { sessions: { conversationOf: () => ({ supervisor: s, hub, budget }) } }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;
  const r = (await execute({ schema, document: parse(`mutation { sendMessage(session: "s", text: "x") { result } }`), contextValue: ctx })) as ExecutionResult<any>;
  const notices = hub.page("s", { latest: true }, 50).events.flatMap((e) => (e.kind === "notice" ? [(e as unknown as { text: string }).text] : []));
  await s.stop();
  return { result: r.data!.sendMessage.result as string, notices };
}

test("中断で取りやめた発言は interrupted、ほかの断りは refused、止まった会話は not_running、渡せたら ok", async () => {
  assert.deepEqual(await sendOnce(async () => ({ accepted: false, code: "provider_error", reason: "中断したので…", interrupted: true })), { result: "interrupted", notices: ["中断したので…"] });
  assert.deepEqual(await sendOnce(async () => ({ accepted: false, code: "timed_out", reason: "答えないので…" })), { result: "refused", notices: ["答えないので…"] });
  assert.deepEqual(await sendOnce(async () => { throw new Error("壊れた"); }), { result: "refused", notices: ["send failed: 壊れた"] });
  assert.deepEqual(await sendOnce(async () => ({ accepted: true, queued: false }), true), { result: "not_running", notices: [] });
  assert.deepEqual(await sendOnce(async () => ({ accepted: true, queued: false })), { result: "ok", notices: [] });
});
