/**
 * 設定の `remoteControl.claude` が裸の名前（"claude"）でも、会話は PATH から探して始まる。
 * 一覧の「使える」（claudeExecutableProblem）と、会話が始まるかが食い違わない。本物の子 process（偽の CLI）で見る。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeConversation } from "../src/agents/claude/conversation.js";
import type { ConversationCreateInput } from "../src/agents/descriptor.js";
import { claudeExecutableProblem } from "../src/agents/registry.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-bare-claude-"));
const BIN = join(ROOT, "bin");
mkdirSync(BIN);
writeFileSync(join(BIN, "claude"), `#!${process.execPath}
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: {} } }) + "\\n");
}).on("close", () => process.exit(0));
`);
chmodSync(join(BIN, "claude"), 0o755);
const PATH = process.env.PATH;
after(() => { process.env.PATH = PATH; rmSync(ROOT, { recursive: true, force: true }); });

async function start(command: string, path: string) {
  process.env.PATH = path; // 一覧の確かめは center の PATH を見る。会話の子の env も同じ PATH
  const budget = createBufferBudget({ epoch: "e" });
  const hub = createConversationHub({ budget });
  const s = createClaudeConversation({
    session: "s", askBroker: createAskBroker({ session: "s", hub }), hub, budget, guard: createProcessGuard({ lockPath: (x) => lockFileIn(join(ROOT, "lock", x)) }),
    cwd: ROOT, env: { PATH: path }, permissionMode: "default", addDirs: () => [], configuredExecutable: command, onStateChange: () => {}, onRestart: () => {}, onSessionId: () => {}, log: () => {},
  } as ConversationCreateInput);
  const r = await s.start();
  const notices = hub.page("s", { latest: true }, 10).events.flatMap((e) => (e.kind === "notice" ? [`${e.code}: ${e.text}`] : []));
  await s.stop();
  return { listed: claudeExecutableProblem(command) === null, started: r.ok, reason: r.ok ? null : r.reason, notices };
}

test("裸の名前: PATH に在れば一覧も会話も使える。無ければ、どちらも使えず、理由を 1 件で知らせる", async () => {
  assert.deepEqual(await start("claude", BIN), { listed: true, started: true, reason: null, notices: [] });
  assert.deepEqual(await start("claude", join(ROOT, "empty")), { listed: false, started: false, reason: "spawn", notices: ["spawn_failed: claude の起動に失敗しました（claude の実行 file が見つからない）"] });
});

test("絶対 path: 在れば使え、無ければ、どちらも使えない", async () => {
  assert.deepEqual(await start(join(BIN, "claude"), join(ROOT, "empty")), { listed: true, started: true, reason: null, notices: [] });
  assert.deepEqual(await start(join(BIN, "gone"), BIN), { listed: false, started: false, reason: "spawn", notices: ["spawn_failed: claude の起動に失敗しました（claude の実行 file が見つからない）"] });
});
