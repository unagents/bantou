/** E3-A: 起き直した時、turn_end なしで切れた最後の turn に interrupted を 1 回だけ足す。 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { closeOpenTurn } from "../src/conversation/interrupted-turn.js";
import type { NormalizedOutput } from "../src/conversation/normalize.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e3-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
after(() => rmSync(ROOT, { recursive: true, force: true }));

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const mkHub = () => {
  const budget = createBufferBudget({ epoch: "ep1" });
  return { budget, hub: createConversationHub({ budget }) };
};
const put = (hub: ReturnType<typeof mkHub>["hub"], body: Record<string, unknown>) =>
  hub.push("s", { type: "event", event: { ...body, at: 1, sessionId: "x" } } as NormalizedOutput);
const evs = (hub: ReturnType<typeof mkHub>["hub"]) => hub.page("s", { latest: true }, 200).events;
const um = { kind: "user_message", text: "hi", from: { kind: "center" }, queued: false };

test("途中の turn: tool_result(error)・ask cancelled・turn_end(interrupted) を足し、2 回目は足さない", () => {
  const { hub } = mkHub();
  put(hub, um);
  put(hub, { kind: "tool_call", toolUseId: "t1", name: "Bash", input: {} });
  put(hub, { kind: "ask", askId: "a1", type: "permission", toolName: "Bash", input: {} });
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x" }), true);
  const e = evs(hub);
  assert.ok(e.some((x) => x.kind === "tool_result" && x.toolUseId === "t1" && x.isError));
  assert.ok(e.some((x) => x.kind === "ask_resolved" && x.askId === "a1" && x.decision === "cancelled"));
  const last = e[e.length - 1]!;
  assert.equal(last.kind, "turn_end");
  assert.equal((last as { result: string }).result, "interrupted");
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x" }), false);
  put(hub, { kind: "divider", reason: "restart" });
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x" }), false);
});

test("正常に終わった turn・発言の無い会話には足さない", () => {
  const { hub } = mkHub();
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x" }), false);
  put(hub, um);
  put(hub, { kind: "turn_end", result: "success" });
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x" }), false);
  assert.equal(evs(hub).length, 2);
});

test("取り込んだだけの会話: assistant の text で終わっていれば足さない。tool_call で切れていれば足す", () => {
  const a = mkHub();
  put(a.hub, um);
  put(a.hub, { kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "ok" });
  assert.equal(closeOpenTurn(a.hub, "s", { sessionId: "x", imported: true }), false);
  const b = mkHub();
  put(b.hub, um);
  put(b.hub, { kind: "tool_call", toolUseId: "t", name: "Bash", input: {} });
  assert.equal(closeOpenTurn(b.hub, "s", { sessionId: "x", imported: true }), true);
});

test("claude の process が turn の途中で落ちて起こし直されたら、divider の前に interrupted が 1 回入る", async () => {
  const { budget, hub } = mkHub();
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, "g", s)) });
  const s = createConversationSupervisor({ session: "sess", guard, hub, budget, claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env } });
  await s.start();
  s.send("crash");
  await until(() => s.restarts === 1 && s.state === "ready");
  const e = hub.page("sess", { latest: true }, 200).events;
  const ends = e.filter((x) => x.kind === "turn_end");
  assert.equal(ends.length, 1);
  assert.equal((ends[0] as { result: string }).result, "interrupted");
  assert.ok(e.findIndex((x) => x.kind === "turn_end") < e.findIndex((x) => x.kind === "divider"));
  await s.stop();
});

// E6: center が正しく止まる時に busy だった印（stoppedBusy）が在れば、取り込んだ会話でも assistant の text で終わった turn に印を付ける
const ab = { kind: "assistant_block", blockType: "text", text: "では次に", messageId: "m1" };
test("E6: 文章の後で止めて起こし直す（取り込み・stoppedBusy）→ 印が付き、2 回目は付かない", () => {
  const { hub } = mkHub();
  put(hub, um);
  put(hub, ab);
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x", imported: true, stoppedBusy: true }), true);
  const last = evs(hub)[evs(hub).length - 1]!;
  assert.equal(last.kind, "turn_end");
  assert.equal((last as { result: string }).result, "interrupted");
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x", imported: true, stoppedBusy: true }), false);
  assert.equal(evs(hub).filter((x) => x.kind === "turn_end").length, 1);
});
test("E6: turn の終わりの後の停止（stoppedBusy でも turn_end が最後）→ 付かない", () => {
  const { hub } = mkHub();
  put(hub, um);
  put(hub, ab);
  put(hub, { kind: "turn_end", result: "success" });
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x", imported: true, stoppedBusy: true }), false);
});
test("E6: 控えが無い（stoppedBusy 無し）→ 今の判定（text で終われば付けない）", () => {
  const { hub } = mkHub();
  put(hub, um);
  put(hub, ab);
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x", imported: true }), false);
});

test("400 件より多い event を持つ turn の途中で切れても、turn の始まりの未完の tool_call と ask を閉じる", () => {
  const { hub } = mkHub();
  put(hub, { kind: "turn_end", result: "success" });
  put(hub, um);
  put(hub, { kind: "tool_call", toolUseId: "old-t", name: "Bash", input: {} });
  put(hub, { kind: "ask", askId: "old-a", type: "permission", toolName: "Bash", input: {} });
  for (let i = 0; i < 700; i++) {
    put(hub, { kind: "tool_call", toolUseId: `t${i}`, name: "Read", input: {} });
    put(hub, { kind: "tool_result", toolUseId: `t${i}`, content: "ok", isError: false });
  }
  put(hub, { kind: "tool_call", toolUseId: "last-t", name: "Bash", input: {} });
  assert.equal(closeOpenTurn(hub, "s", { sessionId: "x" }), true);
  const e = hub.page("s", { latest: true }, 5).events;
  assert.equal(e[e.length - 1]!.kind, "turn_end");
  const all = hub.page("s", { latest: true }, 3000).events;
  assert.ok(all.some((x) => x.kind === "tool_result" && x.toolUseId === "last-t" && x.isError));
  assert.ok(all.some((x) => x.kind === "tool_result" && x.toolUseId === "old-t" && x.isError));
  assert.ok(all.some((x) => x.kind === "ask_resolved" && x.askId === "old-a" && x.decision === "cancelled"));
});
