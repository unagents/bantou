/**
 * 会話を止める時、作業中の CLI が会話の記録を書き終える間を残す（stdin を閉じる → 5 秒で SIGTERM → さらに 3 秒で SIGKILL）。
 * 会話の管理を plugin に移す前の版（a9c18335）と同じ段。3 秒・1 秒に縮めた時は、下の 2 つとも記録が失われた。
 * 本物の子 process（偽の CLI）で見る。2 つを並べて流す（約 6.5 秒）。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeConversation } from "../src/agents/claude/conversation.js";
import type { ConversationCreateInput } from "../src/agents/descriptor.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-stop-grace-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const CLI = join(ROOT, "cli.mjs");
writeFileSync(CLI, `
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const save = (after) => setTimeout(() => {
  writeFileSync(process.env.RECORD, "saved");
  out({ type: "result", subtype: "success", session_id: "s1", is_error: false, result: "done" });
  process.exit(0);
}, after);
createInterface({ input: process.stdin }).on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: {} } });
  if (v.type !== "user") return;
  out({ type: "system", subtype: "init", session_id: "s1" });
  out({ type: "assistant", session_id: "s1", parent_tool_use_id: null, message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } });
}).on("close", () => { if (process.env.WHEN === "eof") save(3500); else setInterval(() => {}, 1000); });
if (process.env.WHEN === "term") process.on("SIGTERM", () => save(1500));
`);

async function stopWhileWorking(when: "eof" | "term"): Promise<{ saved: boolean; state: string }> {
  const record = join(ROOT, `${when}.record`);
  const budget = createBufferBudget({ epoch: "e" });
  const hub = createConversationHub({ budget });
  const s = createClaudeConversation({
    session: "s", askBroker: createAskBroker({ session: "s", hub }), hub, budget, guard: createProcessGuard({ lockPath: (x) => lockFileIn(join(ROOT, when, x)) }),
    cwd: ROOT, env: { PATH: process.env.PATH, WHEN: when, RECORD: record }, permissionMode: "default", addDirs: () => [], onStateChange: () => {}, onRestart: () => {}, onSessionId: () => {}, log: () => {},
    overrides: { claudePath: process.execPath, prefixArgs: [CLI] },
  } as ConversationCreateInput);
  assert.deepEqual(await s.start(), { ok: true });
  const working = new Promise<void>((resolve) => { hub.subscribe("s", 0, hub.epoch, (e) => { if (e.kind === "tool_call") resolve(); }); });
  await s.send("go");
  await working;
  await s.stop();
  return { saved: existsSync(record), state: s.state };
}

test("作業中に止めても、CLI が記録を書き終える（stdin が閉じて 3.5 秒後に終わる CLI・SIGTERM から 1.5 秒後に終わる CLI）", async () => {
  const [eof, term] = await Promise.all([stopWhileWorking("eof"), stopWhileWorking("term")]);
  assert.deepEqual({ eof, term }, { eof: { saved: true, state: "stopped" }, term: { saved: true, state: "stopped" } });
});
