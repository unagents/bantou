// ビルド済みの入口（manifest.json の entry）を file URL の動的 import で読み、モデル名の named export を呼ぶ合成試験。
// CLI は現行の試験用の偽物（packages/agent-bridge/test/plugins/claude/fixtures）を使う。実物の claude は使わない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const agentFileURL = new URL(`../${manifest.entry}`, import.meta.url).href;
const FAKE = fileURLToPath(new URL("../../../agent-bridge/test/plugins/claude/fixtures/fake-claude-interactive.mjs", import.meta.url));
const FAKE_INT = fileURLToPath(new URL("./fixtures/fake-claude-interrupt.mjs", import.meta.url));
const base = (o = {}) => ({ pathToClaudeCodeExecutable: FAKE, cwd: tmpdir(), env: { PATH: process.env.PATH ?? "" }, ...o });
const getModel = async (name = manifest.defaultModel) => (await import(agentFileURL))[name]();
const collect = async (q, onMessage) => {
  const msgs = [];
  const timer = setTimeout(() => void q.return(), 20000);
  try { for await (const m of q) { msgs.push(m); await onMessage?.(m, msgs); } } finally { clearTimeout(timer); }
  return msgs;
};
const results = (msgs) => msgs.filter((m) => m.kind === "result");
const texts = (msgs) => msgs.filter((m) => m.kind === "assistant_block").map((m) => m.text);

test("manifest: 入口 file はモデル名の生成関数を named export し、default export を持たない", async () => {
  const mod = await import(agentFileURL);
  assert.equal(manifest.agent, "claude");
  assert.deepEqual(manifest.models, ["sonnet"]);
  assert.ok(manifest.models.includes(manifest.defaultModel));
  for (const name of manifest.models) assert.equal(typeof mod[name], "function");
  assert.equal("default" in mod, false);
  assert.equal(typeof mod[manifest.defaultModel]().query, "function");
});

test("最初の入力 → 確定 message → result(success)。全 message に sessionId、result で stream が終わる", async () => {
  const model = await getModel();
  const msgs = await collect(model.query({ prompt: "hello", options: base() }));
  assert.ok(texts(msgs).includes("echo:hello"), JSON.stringify(msgs));
  const rs = results(msgs);
  assert.equal(rs.length, 1);
  assert.equal(rs[0].type, "success");
  assert.equal(msgs.at(-1).kind, "result");
  for (const m of msgs) assert.equal(m.sessionId, "sess-new", JSON.stringify(m));
});

test("追加入力: 継続入力の stream の 2 件目を 1 件目の result の後に送り、入力ごとに result が返る", async () => {
  const model = await getModel();
  let release;
  const gate = new Promise((r) => { release = r; });
  async function* input() {
    yield "one";
    await gate;
    yield { type: "user", message: { role: "user", content: [{ type: "text", text: "two" }] } };
  }
  const msgs = await collect(model.query({ prompt: input(), options: base() }), (m, all) => { if (m.kind === "result" && results(all).length === 1) release(); });
  assert.deepEqual(texts(msgs).filter((t) => t.startsWith("echo:")), ["echo:one", "echo:two"]);
  assert.deepEqual(results(msgs).map((r) => r.type), ["success", "success"]);
  for (const m of msgs) assert.equal(m.sessionId, "sess-new");
});

test("resume: 既存 session の id が全 message の sessionId になる", async () => {
  const model = await getModel();
  const msgs = await collect(model.query({ prompt: "again", options: base({ resume: "sess-prev" }) }));
  assert.equal(results(msgs)[0]?.type, "success");
  for (const m of msgs) assert.equal(m.sessionId, "sess-prev");
});

test("承認: can_use_tool は canUseTool コールバックへ渡り、答えが CLI へ届く", async () => {
  const model = await getModel();
  const asked = [];
  const canUseTool = async (toolName, input) => { asked.push({ toolName, input }); return { behavior: "allow", updatedInput: input }; };
  const msgs = await collect(model.query({ prompt: "ask", options: base({ canUseTool }) }));
  assert.deepEqual(asked, [{ toolName: "Bash", input: { command: "ls" } }]);
  assert.ok(texts(msgs).includes("got:allow"), JSON.stringify(msgs));
  assert.equal(results(msgs).at(-1)?.type, "success");
});

test("失敗: 無い session の resume は result(error) で終わる", async () => {
  const model = await getModel();
  const msgs = await collect(model.query({ prompt: "x", options: base({ resume: "missing" }) }));
  const rs = results(msgs);
  assert.equal(rs.length, 1, JSON.stringify(msgs));
  assert.equal(rs[0].type, "error");
  assert.equal(msgs.at(-1).kind, "result");
});

test("中断: query の interrupt が CLI の interrupt に届き、result(interrupted) で stream が終わる", async () => {
  const model = await getModel();
  const q = model.query({ prompt: "hold", options: base({ pathToClaudeCodeExecutable: FAKE_INT }) });
  let sent = false;
  // 偽 CLI は interrupt の control を受けた時だけ result を返す（届かなければ result は来ない）
  const msgs = await collect(q, async (m) => { if (!sent && m.kind === "assistant_block") { sent = true; await q.interrupt(); } });
  assert.equal(sent, true, JSON.stringify(msgs));
  assert.ok(texts(msgs).includes("working"));
  const rs = results(msgs);
  assert.equal(rs.length, 1, JSON.stringify(msgs));
  assert.equal(rs[0].type, "interrupted");
  assert.equal(msgs.at(-1).kind, "result");
  for (const m of msgs) assert.equal(m.sessionId, "sess-int");
});
