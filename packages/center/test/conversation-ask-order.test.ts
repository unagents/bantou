/**
 * 許可の問いが、先に出た道具の行より前に画面へ出ない（Issue #8）。本物の子 process（偽の CLI）で、道具の行と問いの間隔を変えて 30 回ずつ見る。
 * 切り替える前の版（a9c18335）は、どの間隔でも逆 0 回。問いを event と別の道で出していた時は、同じ時 27 回、20 ms 空けても 2 回逆だった。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeConversation } from "../src/agents/claude/conversation.js";
import type { ConversationCreateInput } from "../src/agents/descriptor.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-ask-order-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const TIMES = 30;
const CLI = join(ROOT, "cli.mjs");
writeFileSync(CLI, `
import { createInterface } from "node:readline";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const gap = process.env.ASK_GAP;
let n = 0;
const step = () => {
  n++;
  out({ type: "assistant", session_id: "s1", parent_tool_use_id: null, message: { id: "m" + n, role: "assistant", content: [{ type: "tool_use", id: "t" + n, name: "Bash", input: { n } }] } });
  const ask = () => out({ type: "control_request", request_id: "q" + n, request: { subtype: "can_use_tool", tool_name: "Bash", input: { n } } });
  if (gap === "same") ask(); else if (gap === "immediate") setImmediate(ask); else setTimeout(ask, Number(gap));
};
createInterface({ input: process.stdin }).on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") return out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: {} } });
  if (v.type === "user") { out({ type: "system", subtype: "init", session_id: "s1" }); step(); }
  if (v.type === "control_response" && n < ${TIMES}) step();
}).on("close", () => process.exit(0));
`);

for (const gap of ["same", "immediate", "1", "5", "20"]) {
  test(`道具の行と問いの間隔 ${gap}: ${TIMES} 回とも、道具の行が先`, async () => {
    const budget = createBufferBudget({ epoch: "e" });
    const hub = createConversationHub({ budget });
    const askBroker = createAskBroker({ session: "s", hub });
    const s = createClaudeConversation({
      session: "s", askBroker, hub, budget, guard: createProcessGuard({ lockPath: (x) => lockFileIn(join(ROOT, gap, x)) }),
      cwd: ROOT, env: { PATH: process.env.PATH, ASK_GAP: gap }, permissionMode: "default", addDirs: () => [], onStateChange: () => {}, onRestart: () => {}, onSessionId: () => {}, log: () => {},
      overrides: { claudePath: process.execPath, prefixArgs: [CLI] },
    } as ConversationCreateInput);
    const order: string[] = [];
    const done = new Promise<void>((resolve) => {
      hub.subscribe("s", 0, hub.epoch, (e) => {
        if (e.kind === "tool_call") order.push(`t${(e.input as { n: number }).n}`);
        if (order.length >= TIMES * 2) resolve();
        if (e.kind !== "ask") return;
        order.push(`q${(e.input as { n: number }).n}`);
        if (order.length >= TIMES * 2) resolve();
        setImmediate(() => askBroker.answer(e.askId, { decision: "allow" }, { kind: "web" }));
      });
    });
    await s.start();
    await s.send("go");
    await done;
    await s.stop();
    assert.deepEqual(order, Array.from({ length: TIMES }, (_, i) => [`t${i + 1}`, `q${i + 1}`]).flat());
    assert.equal(askBroker.pending().length, 0);
  });
}
