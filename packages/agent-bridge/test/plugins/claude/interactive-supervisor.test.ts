/**
 * center の conversation-supervisor 系の test のうち provider の側の物を、同じ題・同じ期待で plugin の入口から通す（偽の CLI）。
 * 移した元: conversation-supervisor.test.ts / conversation-context-poll.test.ts / conversation-first-message-b12.test.ts /
 * conversation-interrupted-turn-e3.test.ts（closeOpenTurn の plugin 側）/ conversation-attachments-b14.test.ts（content の形）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type InteractiveDeps } from "../../../src/plugins/claude/interactive.ts";
import { startWith } from "./helpers/start-with.ts";
import type { AgentHandle, RunRequest, RuntimeEvent, ToolApproval } from "@agent-hand/bantou-agent-bridge/runtime";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), "bantou-isup-"));
const handles: AgentHandle[] = [];
after(async () => { for (const h of handles) await h.close().catch(() => {}); rmSync(TMP, { recursive: true, force: true }); });

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 10)); }
};
function setup(over: Partial<RunRequest> = {}, env: Record<string, string> = {}, deps: Partial<InteractiveDeps> = {}) {
  const events: RuntimeEvent[] = [];
  const h = startWith(
    { ...testDeps(), claudePath: process.execPath, prefixArgs: [FAKE], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 3000, ...deps },
    { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "", ...env }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500, ...over },
    new AbortController().signal,
  );
  handles.push(h);
  void (async () => { for await (const e of h.events) events.push(e); })();
  const kinds = () => events.map((e) => e.kind);
  // normalizer の system/init の status（turn の始めの running。今の center も hub に入れている）は、plugin の最初の idle より前に出るので除く
  const states = () => { const all = events.flatMap((e) => (e.kind === "status" ? [e.state] : [])); const i = all.indexOf("idle"); return i < 0 ? [] : all.slice(i); };
  return { h, events, kinds, states };
}
const end = (events: RuntimeEvent[]) => events.find((e) => e.kind === "run_end") as Extract<RuntimeEvent, { kind: "run_end" }> | undefined;

test("起動 → initialize → idle → 最初の発言が送られ応答が出る（status は idle → running → idle）", async () => {
  const t = setup({ input: { text: "hello" } });
  await until(() => t.kinds().includes("turn_end"));
  const k = t.kinds();
  assert.ok(k.indexOf("assistant_block") >= 0);
  await until(() => t.states().at(-1) === "idle");
  assert.deepEqual(t.states().filter((s, i, a) => s !== a[i - 1]).slice(0, 3), ["idle", "running", "idle"]);
  assert.deepEqual(t.h.capabilities, { interrupt: true, setModel: "now", setPermissionMode: "now", steer: true, images: true, contextUsage: true, resume: true });
});

test("input が空なら最初の発言を送らない（idle のまま）", async () => {
  const t = setup({ input: { text: "" } });
  await until(() => t.states().includes("idle"));
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(t.states(), ["idle"]);
  assert.equal(t.kinds().includes("assistant_block"), false);
});

test("発言 → 応答の event が出て、interrupt・setPermissionMode が control で通る", async () => {
  const out = join(TMP, "ctl1.jsonl");
  const t = setup({}, { FAKE_CONTROL_OUT: out });
  await until(() => t.states().includes("idle"));
  await t.h.send({ text: "q1" });
  await until(() => t.kinds().includes("turn_end"));
  await until(() => t.states().at(-1) === "idle");
  await assert.rejects(() => t.h.interrupt(), (e: unknown) => (e as { code?: string }).code === "not_running");
  await t.h.send({ text: "midturn" });
  await until(() => t.states().at(-1) === "running");
  await t.h.interrupt();
  await t.h.setPermissionMode("plan");
  const lines = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.subtype === "interrupt"));
  assert.deepEqual(lines.find((l) => l.subtype === "set_permission_mode"), { subtype: "set_permission_mode", mode: "plan" });
});

test("落ちたら --resume <id> で 1 回起こし直し、divider(restart, attempt 1) と interrupted の turn_end が 1 回入る", async () => {
  const t = setup({ input: { text: "crash" } });
  await until(() => t.events.some((e) => e.kind === "divider"));
  const div = t.events.find((e) => e.kind === "divider") as { reason: string; attempt: number };
  assert.deepEqual([div.reason, div.attempt], ["restart", 1]);
  const ends = t.events.filter((e) => e.kind === "turn_end");
  assert.equal(ends.length, 1);
  assert.deepEqual({ ...ends[0] }, { kind: "turn_end", result: "interrupted", reason: "restart" });
  await until(() => t.states().at(-1) === "idle");
  await t.h.send({ text: "again" });
  await until(() => t.kinds().filter((k) => k === "turn_end").length >= 2);
  // session id は替わらず、同じ id を 2 度知らせない
  assert.deepEqual(t.events.filter((e) => e.kind === "provider_session"), [{ kind: "provider_session", id: "s1", prev: null }]);
  assert.equal(end(t.events), undefined);
});

test("起こし直しの後にも落ちたら終端の error（crashed）。止めた時は起こし直さない", async () => {
  const t = setup({ input: { text: "crash" } }, { FAKE_CRASH_ON_RESUME: "1" });
  await until(() => end(t.events) !== undefined);
  assert.equal(end(t.events)!.result.outcome, "error");
  assert.equal(end(t.events)!.result.error?.code, "crashed");
  assert.equal(t.events.filter((e) => e.kind === "divider").length, 1);
  const t2 = setup();
  await until(() => t2.states().includes("idle"));
  await t2.h.close();
  await until(() => end(t2.events) !== undefined);
  assert.equal(end(t2.events)!.result.outcome, "cancelled");
  assert.equal(t2.events.filter((e) => e.kind === "divider").length, 0);
});

test("/clear で session_id が替わると provider_session が 1 度だけ出る", async () => {
  const t = setup({ input: { text: "/clear" } });
  await until(() => t.events.some((e) => e.kind === "provider_session" && e.id === "s-clear"));
  assert.deepEqual(t.events.filter((e) => e.kind === "provider_session"), [{ kind: "provider_session", id: "s1", prev: null }, { kind: "provider_session", id: "s-clear", prev: "s1" }]);
});

test("resume の起動: 同じ id は知らせない", async () => {
  const t = setup({ resumeRef: "s9", input: { text: "hi" } });
  await until(() => t.kinds().includes("turn_end"));
  assert.equal(t.events.filter((e) => e.kind === "provider_session").length, 0);
});

test("許可の問い: kind・suggestions が host に届き、allow + remember は updatedPermissions になる。status は waiting_ask → running", async () => {
  const outFile = join(TMP, "ask1.json");
  let seen: { kind?: string; toolName?: string } | undefined;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const approval: ToolApproval = async (r) => { seen = r; await gate; return { decision: "allow", remember: true, updatedInput: { command: "ls -l" } }; };
  const t = setup({}, { FAKE_ASK_OUT: outFile }, { approval });
  await until(() => t.states().includes("idle"));
  await t.h.send({ text: "ask" });
  await until(() => t.states().includes("waiting_ask"));
  assert.equal(seen?.kind, "permission");
  release();
  await until(() => t.states().at(-1) === "idle");
  assert.deepEqual(t.states().filter((s, i, a) => s !== a[i - 1]).slice(0, 4), ["idle", "running", "waiting_ask", "running"]);
  const resp = JSON.parse(readFileSync(outFile, "utf8")).response;
  assert.equal(resp.behavior, "allow");
  assert.deepEqual(resp.updatedInput, { command: "ls -l" });
  assert.equal(resp.updatedPermissions, undefined, "suggestions が無い問いでは remember を渡さない");
});

test("許可の問い: deny・answer の形", async () => {
  const outFile = join(TMP, "ask2.json");
  const t = setup({}, { FAKE_ASK_OUT: outFile }, { approval: async () => ({ decision: "deny" }) });
  await until(() => t.states().includes("idle"));
  await t.h.send({ text: "ask" });
  await until(() => existsSync(outFile));
  assert.deepEqual(JSON.parse(readFileSync(outFile, "utf8")).response, { behavior: "deny", message: "ユーザーが拒否しました" });
});

test("context: result の後に get_context_usage を 1 回聞き、context の event を出す。unsupported なら以後呼ばない", async () => {
  const t = setup({ input: { text: "a" } });
  await until(() => t.kinds().includes("context"));
  const c = t.events.find((e) => e.kind === "context") as { totalTokens: number; windowTokens: number; percentage: number };
  assert.deepEqual([c.totalTokens, c.windowTokens], [1000, 200000]);
  const out = join(TMP, "ctl2.jsonl");
  const u = setup({ input: { text: "a" } }, { FAKE_CTX: "unsupported", FAKE_CONTROL_OUT: out });
  await until(() => u.kinds().includes("turn_end"));
  await u.h.send({ text: "b" });
  await until(() => u.kinds().filter((k) => k === "turn_end").length >= 2);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(u.kinds().includes("context"), false);
  assert.equal(readFileSync(out, "utf8").split("\n").filter((l) => l.includes("get_context_usage")).length, 1);
});

test("center の send の無い turn（peer）も running になる", async () => {
  const t = setup({}, { FAKE_PEER: "1" });
  await until(() => t.kinds().includes("turn_end"));
  assert.ok(t.states().includes("running"));
  await until(() => t.states().at(-1) === "idle");
});

test("途中（result 前）で落ちた turn は interrupted の turn_end で 1 回閉じる", async () => {
  const t = setup({ input: { text: "midturn" } });
  await until(() => t.kinds().includes("assistant_block"));
  await t.h.send({ text: "crash" });
  await until(() => t.events.some((e) => e.kind === "divider"));
  assert.equal(t.events.filter((e) => e.kind === "turn_end").length, 1);
});

test("添付: 画像は content block、ほかは path を文に足す。大きすぎる画像は断る", async () => {
  const out = join(TMP, "user.jsonl");
  const png = join(TMP, "a.png"); writeFileSync(png, Buffer.from("PNGDATA"));
  const txt = join(TMP, "b.txt"); writeFileSync(txt, "x");
  const big = join(TMP, "big.png"); writeFileSync(big, Buffer.alloc(64));
  const t = setup({}, { FAKE_USER_OUT: out }, { maxImageBytes: 32 });
  await until(() => t.states().includes("idle"));
  await assert.rejects(() => t.h.send({ text: "x", attachments: [{ ref: { id: "big.png" }, path: big, image: true }] }));
  const t2 = setup({}, { FAKE_USER_OUT: out });
  await until(() => t2.states().includes("idle"));
  await t2.h.send({ text: "see", attachments: [{ ref: { id: "a.png" }, path: png, image: true }, { ref: { id: "b.txt" }, path: txt, image: false }] });
  await until(() => existsSync(out));
  const content = JSON.parse(readFileSync(out, "utf8").trim().split("\n").at(-1)!).message.content;
  assert.deepEqual(content, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("PNGDATA").toString("base64") } },
    { type: "text", text: `see ${txt} ` },
  ]);
});

test("起動の引数: providerOptions の pluginDirs・mcpConfig・settings・appendSystemPrompt がそのまま渡る", async () => {
  const out = join(TMP, "argv.json");
  const t = setup(
    { input: { text: "" }, modelValue: "opus", permissionPolicy: { mode: "plan" }, providerOptions: { claude: { pluginDirs: ["/p/a", "/p/b"], mcpConfig: "{\"mcpServers\":{}}", settings: "{\"a\":1}", appendSystemPrompt: "s -- t" } } },
    { FAKE_ARGV_OUT: out },
  );
  await until(() => existsSync(out) && t.states().includes("idle"));
  const argv: string[] = JSON.parse(readFileSync(out, "utf8")).argv;
  assert.deepEqual(argv, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompt-tool", "stdio",
    "--permission-mode", "plan", "--model", "opus", "--append-system-prompt", "s -- t", "--plugin-dir", "/p/a", "--plugin-dir", "/p/b", "--mcp-config", "{\"mcpServers\":{}}", "--settings", "{\"a\":1}"]);
});
