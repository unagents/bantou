/**
 * JAI の会話の supervisor（src/agents/jai/supervisor.ts）と normalizer の test。偽の子 process（fixtures/fake-jai-session.mjs）だけを起こす。
 * 一時の dir（lock）は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createJaiConversationSupervisor, jaiStdioMcp, type JaiConversationSupervisorOptions } from "../src/agents/jai/supervisor.js";
import { JAI_DEFAULT_AGENT_ID } from "../src/agents/jai/options.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-jai-supervisor-"));
const FAKE = fileURLToPath(new URL("../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

let n = 0;
function setup(extra: Partial<JaiConversationSupervisorOptions> = {}, mode = "normal") {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const states: SupervisorState[] = [];
  const firsts: boolean[] = [];
  const s = createJaiConversationSupervisor({
    session: "sess",
    guard,
    hub,
    budget,
    command: process.execPath,
    args: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: mode },
    start: { agent: "ag-1" },
    askBroker: broker,
    onStateChange: (st) => states.push(st),
    onFirstMessage: (sent) => firsts.push(sent),
    ...extra,
  });
  sups.push(s);
  const events = () => hub.page("sess", { latest: true }, 200).events;
  const texts = () => events().flatMap((e) => (e.kind === "assistant_block" && e.block === "text" ? [e.text] : []));
  const notices = () => events().flatMap((e) => (e.kind === "notice" ? [e.code] : []));
  const results = () => events().flatMap((e) => (e.kind === "tool_result" ? [e] : []));
  const params = () => texts().filter((x) => x.startsWith("{")).map((x) => JSON.parse(x) as Record<string, unknown>);
  const lockPath = lockFileIn(join(base, "sess"));
  return { s, hub, broker, states, firsts, events, texts, notices, results, params, lockPath };
}

test("起動 → hello → start → ready → 最初の発言が流れ、run.completed で ready に戻る", async () => {
  const t = setup({ firstMessage: { text: "hello" } });
  assert.equal(t.s.inputLocked, true);
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.equal(t.s.sessionId, "jc-1");
  assert.ok(existsSync(t.lockPath));
  await until(() => t.texts().includes("echo hello"));
  await until(() => t.s.state === "ready");
  assert.deepEqual(t.states, ["ready", "busy", "ready"]);
  assert.deepEqual(t.firsts, [true]);
  assert.equal(t.s.inputLocked, false);
  const ev = t.events();
  assert.ok(ev.some((e) => e.kind === "user_message" && e.text === "hello" && e.queued === false));
  assert.ok(ev.some((e) => e.kind === "status" && e.state === "running"));
  assert.ok(ev.some((e) => e.kind === "turn_end" && e.result === "success"));
  assert.deepEqual(t.texts(), ["echo hello"]);
  await t.s.stop();
  assert.equal(t.s.state, "stopped");
  assert.ok(!existsSync(t.lockPath));
  assert.equal(await t.s.send("x"), false);
});

test("start の項目が橋に渡る（MCP は stdio だけ）。setModel は待機中ならすぐ、run 中なら run の終わりに届く。許可の方式は unsupported", async () => {
  const t = setup({ start: { agent: "ag-1", model: "jai-a", project: "p1", instructions: "inst", mcp: { local: { command: "node", args: ["x"] }, remote: { url: "http://x" } } } });
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.ok(t.notices().includes("jai_mcp_unsupported"));
  t.s.send("params");
  await until(() => t.params().length === 1);
  // addon（JAI_ADDON_PATH）は test の環境で変わるので比べない
  const firstParams = { ...t.params()[0]! };
  delete firstParams.addon;
  assert.deepEqual(firstParams, { agent: "ag-1", model: "jai-a", project: "p1", resume: null, systemPrompt: "inst", instructions: null, cwd: process.cwd(), mcp: ["local"], mcpServers: { local: { command: "node", args: ["x"] } }, builtinTools: true, toolRuns: 0 });
  await until(() => t.s.state === "ready");
  assert.deepEqual(await t.s.setModel("jai-b"), { ok: true, response: { model: "jai-b" } });
  const mode = await t.s.setPermissionMode("default");
  assert.equal(mode.ok, false);
  if (!mode.ok) assert.equal(mode.kind, "unsupported");
  t.s.send("params");
  await until(() => t.params().length === 2);
  assert.equal(t.params()[1]!.model, "jai-b");
  await until(() => t.s.state === "ready");
  t.s.send("hold");
  await until(() => t.events().filter((e) => e.kind === "status" && e.state === "running").length === 3);
  assert.equal((await t.s.setModel("jai-c")).ok, true);
  assert.equal((await t.s.interrupt()).ok, true);
  await until(() => t.s.state === "ready");
  t.s.send("params");
  await until(() => t.params().length === 3);
  assert.equal(t.params()[2]!.model, "jai-c");
  assert.deepEqual(jaiStdioMcp({ a: { command: "x", env: { K: "v" } }, b: { command: "" }, c: "bad" }), { servers: { a: { command: "x", env: { K: "v" } } }, dropped: ["b", "c"], unresolved: [] });
  // 橋は ${VAR} を展開しないので、center が展開してから渡す。参照先が無い server は付けない
  assert.deepEqual(
    jaiStdioMcp({ a: { command: "x", args: ["--k=${A}"], env: { K: "${A}", L: "p-${B:-d}" } }, b: { command: "y", env: { K: "${NONE}" } } }, { A: "1" }),
    { servers: { a: { command: "x", args: ["--k=1"], env: { K: "1", L: "p-d" } } }, dropped: [], unresolved: ["b"] },
  );
});

test("続きの起動は resume を渡す。agent の指定が無ければ固定の id で起こす", async () => {
  const t = setup({ resumeSessionId: "jc-9" });
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.equal(t.s.sessionId, "jc-9");
  t.s.send("params");
  await until(() => t.params().length === 1);
  assert.equal(t.params()[0]!.resume, "jc-9");
  assert.equal(t.params()[0]!.model, null);
  await t.s.stop();
  const none = setup({ start: {} });
  assert.deepEqual(await none.s.start(), { ok: true });
  none.s.send("params");
  await until(() => none.params().length === 1);
  assert.equal(none.params()[0]!.agent, JAI_DEFAULT_AGENT_ID);
  assert.equal(none.params()[0]!.project ?? null, null);
});

test("run 中の発言は queued。interrupt で turn_end interrupted になり ready に戻る", async () => {
  const t = setup();
  await t.s.start();
  assert.equal((await t.s.interrupt()).ok, false);
  t.s.send("hold");
  await until(() => t.events().some((e) => e.kind === "status" && e.state === "running"));
  assert.equal(t.s.state, "busy");
  assert.equal(await t.s.send("more"), true);
  assert.ok(t.events().some((e) => e.kind === "user_message" && e.text === "more" && e.queued === true));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await t.s.interrupt()).ok, true);
  await until(() => t.s.state === "ready");
  // 途中まで来ていた文は、中断で確定する
  assert.deepEqual(t.texts(), ["queued more"]);
  assert.ok(t.events().some((e) => e.kind === "turn_end" && e.result === "interrupted"));
});

test("許可の要る道具は broker の ask になり、allow / deny が橋に返る", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  const ask = t.broker.pending()[0]!;
  assert.equal(ask.type, "permission");
  assert.equal(ask.toolName, "shell");
  assert.deepEqual(ask.input, { command: "rm x" });
  assert.ok(t.events().some((e) => e.kind === "tool_call" && e.name === "shell" && e.toolUseId === "c-1"));
  assert.deepEqual(t.broker.answer(ask.askId, { decision: "allow" }, { kind: "center" }), { ok: true, decision: "allow" });
  await until(() => t.texts().some((x) => x.startsWith("allowed")));
  await until(() => t.s.state === "ready");
  assert.equal(t.results().at(-1)!.isError, false);
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  t.broker.answer(t.broker.pending()[0]!.askId, { decision: "deny", message: "nope" }, { kind: "center" });
  await until(() => t.texts().includes("denied nope"));
  const last = t.results().at(-1)!;
  assert.equal(last.isError, true);
  assert.equal(last.outcome, "denied");
});

test("core 互換の橋で、通常承認と同値の入力の承認は updatedInput を付けず実行できる", async () => {
  const t = setup({ permissionMode: "default" }, "core-approval");
  assert.deepEqual(await t.s.start(), { ok: true });
  const cases = [
    { text: "ask", reply: { decision: "allow" as const } },
    { text: "ask", reply: { decision: "allow" as const, updatedInput: { command: "rm x" } } },
    // オブジェクトのキー順が違っても、配列・null を含め構造が同じなら変更ではない。
    { text: "ask-nested", reply: { decision: "allow" as const, updatedInput: { options: { b: [true, null, { z: 2, x: "y" }], a: 1 }, command: "rm x" } } },
  ];
  for (const [i, c] of cases.entries()) {
    assert.equal(await t.s.send(c.text), true);
    await until(() => t.broker.pending().length === 1);
    assert.deepEqual(t.broker.answer(t.broker.pending()[0]!.askId, c.reply, { kind: "center" }), { ok: true, decision: "allow" });
    await until(() => t.s.state === "ready");
    assert.equal(t.results().length, i + 1);
    assert.equal(t.results().at(-1)!.isError, false);
    assert.equal(t.texts().at(-1), "allowed");
  }
  // 本当に違う引数は握りつぶさず橋へ渡す。未対応の core は実行せず拒む。
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  t.broker.answer(t.broker.pending()[0]!.askId, { decision: "allow", updatedInput: { command: "ls" } }, { kind: "center" });
  await until(() => t.s.state === "ready");
  assert.equal(t.results().at(-1)!.isError, true);
  assert.ok(t.texts().at(-1)!.includes("承認時の引数の変更には未対応"));
  t.s.send("params");
  await until(() => t.params().length === 1);
  assert.equal(t.params()[0]!.toolRuns, 3);
});

test("入力を書き換えた許可は updatedInput が橋に渡る。許可待ちの中断は ask を取り消し、道具を interrupted で閉じる", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  t.broker.answer(t.broker.pending()[0]!.askId, { decision: "allow", updatedInput: { command: "ls" } }, { kind: "center" });
  await until(() => t.texts().includes('allowed {"command":"ls"}'));
  await until(() => t.s.state === "ready");
  assert.equal(t.results().at(-1)!.isError, false);
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  await t.s.interrupt();
  await until(() => t.s.state === "ready");
  assert.equal(t.broker.pending().length, 0);
  assert.equal(t.results().at(-1)!.outcome, "interrupted");
  assert.ok(t.events().some((e) => e.kind === "ask_resolved" && e.decision === "cancelled"));
});

test("許可の要らない道具は ask にせず tool_call と tool_result になる。broker が無ければ許可の要る道具は deny", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("tool");
  await until(() => t.texts().includes("read done"));
  assert.equal(t.broker.pending().length, 0);
  assert.ok(t.events().some((e) => e.kind === "tool_call" && e.name === "read" && e.toolUseId === "c-1"));
  assert.deepEqual(t.results().map((r) => [r.toolUseId, r.isError, r.content]), [["c-1", false, ""]]);
  const nb = setup({ askBroker: undefined });
  await nb.s.start();
  nb.s.send("ask");
  await until(() => nb.texts().includes("denied no ask broker"));
  assert.equal(nb.results().at(-1)!.outcome, "denied");
});

test("permissionMode が auto の時は、許可の要る道具を broker に問わず許す（broker が無くても許す）。default は broker に問う", async () => {
  const t = setup({ permissionMode: "auto" });
  await t.s.start();
  t.s.send("ask");
  await until(() => t.texts().some((x) => x.startsWith("allowed")));
  await until(() => t.s.state === "ready");
  assert.equal(t.broker.pending().length, 0);
  assert.ok(!t.events().some((e) => e.kind === "ask"));
  assert.ok(t.events().some((e) => e.kind === "tool_call" && e.name === "shell" && e.toolUseId === "c-1"));
  assert.equal(t.results().at(-1)!.isError, false);
  const nb = setup({ permissionMode: "auto", askBroker: undefined });
  await nb.s.start();
  nb.s.send("ask");
  await until(() => nb.texts().some((x) => x.startsWith("allowed")));
  assert.equal(nb.results().at(-1)!.isError, false);
  const d = setup({ permissionMode: "default" });
  await d.s.start();
  d.s.send("ask");
  await until(() => d.broker.pending().length === 1);
  await d.s.interrupt();
  await until(() => d.s.state === "ready");
});

test("サブエージェント 2 件が並んで動いても文は混ざらず、親の Agent の下に入る。進行中の文は main だけ", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("sub");
  await until(() => t.texts().includes("merged"));
  const ev = t.events();
  const blocks = ev.flatMap((e) => (e.kind === "assistant_block" ? [[e.text, e.parentToolUseId ?? null]] : []));
  assert.deepEqual(blocks, [["plan", null], ["code ", "s-91"], ["done", "s-91"], ["find done", "s-92"], ["merged", null]]);
  const calls = ev.flatMap((e) => (e.kind === "tool_call" ? [[e.toolUseId, e.name, e.parentToolUseId ?? null]] : []));
  assert.deepEqual(calls, [["s-91", "Agent", null], ["s-92", "Agent", null], ["c-91", "read", "s-91"]]);
  assert.deepEqual(ev.find((e) => e.kind === "tool_call" && e.toolUseId === "s-91")?.input, { description: "coder" });
  assert.deepEqual(t.results().map((r) => [r.toolUseId, r.isError, r.parentToolUseId ?? null]), [["c-91", false, "s-91"], ["s-91", false, null], ["s-92", false, null]]);
  await until(() => t.s.state === "ready");
});

test("橋が落ちたら同じ会話で 1 回だけ起こし直す（過去の道具は再実行しない）。2 回目は failed", async () => {
  const restarts: number[] = [];
  const t = setup({ onRestart: (i) => restarts.push(i.attempt) });
  await t.s.start();
  t.s.send("tool");
  await until(() => t.texts().includes("read done"));
  await until(() => t.s.state === "ready");
  t.s.send("die");
  await until(() => t.s.restarts === 1 && t.s.state === "ready");
  assert.deepEqual(restarts, [1]);
  assert.ok(t.events().some((e) => e.kind === "divider" && e.reason === "restart"));
  assert.ok(t.events().some((e) => e.kind === "turn_end" && e.result === "error" && e.reason === "process_exited"));
  t.s.send("params");
  await until(() => t.params().length === 1);
  assert.equal(t.params()[0]!.resume, "jc-1");
  assert.equal(t.params()[0]!.toolRuns, 0);
  await until(() => t.s.state === "ready");
  t.s.send("die");
  await until(() => t.s.state === "failed");
  assert.ok(t.notices().includes("process_exited"));
  assert.ok(!existsSync(t.lockPath));
  assert.equal(await t.s.send("x"), false);
});

test("起動の失敗: start のエラー・start の答えが来ない・続けられない会話", async () => {
  const auth = setup({ firstMessage: { text: "hello" } }, "auth");
  assert.deepEqual(await auth.s.start(), { ok: false, reason: "initialize", message: "start: internal JAI の Project の鍵を使えません（未設定・空・空白や制御文字が入っている・project.json を読めないか JSON の形が崩れている）。JAI_PROJECT_API_KEY か、jai-tui の project.json（既定 ~/.config/jai-tui/project.json。{\"apiKey\": \"...\"} を所有者だけが読める権限で）を確かめてください" });
  assert.equal(auth.s.state, "failed");
  assert.ok(auth.notices().includes("initialize_failed"));
  assert.deepEqual(auth.firsts, [false]);
  assert.equal(auth.s.inputLocked, false);
  assert.ok(!existsSync(auth.lockPath));
  const silent = setup({ readyTimeoutMs: 150 }, "silent-start");
  assert.deepEqual(await silent.s.start(), { ok: false, reason: "initialize", message: "start: timeout" });
  assert.equal(silent.s.state, "failed");
  const gone = setup({ resumeSessionId: "jc-9" }, "resume-fail");
  assert.deepEqual(await gone.s.start(), { ok: false, reason: "initialize", message: "start: resumeFailed 前の会話を JAI の SDK から再開できません。新しい会話で始めてください" });
});

test("run の失敗・上限は notice と turn_end error。子は生きたまま ready に戻る", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("expire");
  await until(() => t.events().some((e) => e.kind === "turn_end" && e.result === "error" && e.reason === "auth"));
  assert.ok(t.notices().includes("auth_required"));
  await until(() => t.s.state === "ready");
  t.s.send("fail");
  await until(() => t.notices().includes("jai_error"));
  await until(() => t.s.state === "ready");
  t.s.send("limit");
  await until(() => t.events().some((e) => e.kind === "turn_end" && e.result === "error" && e.reason === "limit"));
  assert.ok(t.notices().includes("jai_limit"));
  await until(() => t.s.state === "ready");
  assert.equal(t.s.restarts, 0);
  t.s.send("nodelta");
  await until(() => t.texts().includes("only final"));
});

test("形の違う event は notice を出して続け、知らない type は読み飛ばす。JSON でない行は起こし直さず failed", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("malformed");
  await until(() => t.texts().includes("after malformed"));
  assert.ok(t.notices().includes("jai_invalid_message"));
  await until(() => t.s.state === "ready");
  t.s.send("unknown");
  await until(() => t.texts().includes("echo unknown"));
  await until(() => t.s.state === "ready");
  t.s.send("bad");
  await until(() => t.s.state === "failed");
  assert.ok(t.notices().includes("protocol_error"));
  assert.equal(t.s.restarts, 0);
  assert.ok(!existsSync(t.lockPath));
});

test("発言を受けた合図（run.started）が来なければ時間切れで ready に戻し、最初の発言は渡らなかったとする", async () => {
  // 偽の橋は swallow の発言を受け取るが、run を始めない
  const t = setup({ firstMessage: { text: "swallow" }, turnStartTimeoutMs: 100 });
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.equal(t.s.state, "busy");
  await until(() => t.s.state === "ready");
  assert.deepEqual(t.firsts, [false]);
  assert.ok(t.notices().includes("turn_start_timeout"));
});

test("使用量の知らせは onUsage だけに渡し、会話の hub には入れない。形の違う知らせは渡さない", async () => {
  const got: unknown[] = [];
  const t = setup({ onUsage: (r) => got.push(r) });
  assert.deepEqual(await t.s.start(), { ok: true });
  for (const text of ["usage:bad", "usage:12440", "usage:none"]) {
    await until(() => t.s.state === "ready");
    assert.equal(await t.s.send(text), true);
    await until(() => t.s.state === "ready");
  }
  await until(() => got.length === 2);
  assert.deepEqual(got, [{ measured: true, usedTokens: 12440, runModel: null, runAgeMs: 1 }, { measured: false, runModel: null, runAgeMs: 1 }]);
  assert.ok(!t.events().some((e) => e.kind === "context"));
});

test("#94: 同じ会話の続きの起動でも、その時の指示が systemPrompt に載る。指示が無ければ載せない（古い指示を残さない）。発言の本文には混ぜない", async () => {
  const a = setup({ resumeSessionId: "jc-9", start: { agent: "ag-1", instructions: "new-inst" } });
  assert.deepEqual(await a.s.start(), { ok: true });
  assert.equal(a.s.sessionId, "jc-9");
  a.s.send("params");
  await until(() => a.params().length === 1);
  assert.equal(a.params()[0]!.resume, "jc-9");
  assert.equal(a.params()[0]!.systemPrompt, "new-inst");
  assert.equal(a.params()[0]!.instructions, null);
  assert.deepEqual(a.events().flatMap((e) => (e.kind === "user_message" ? [e.text] : [])), ["params"]);
  await a.s.stop();
  const b = setup({ resumeSessionId: "jc-9", start: { agent: "ag-1" } });
  assert.deepEqual(await b.s.start(), { ok: true });
  assert.equal(b.s.sessionId, "jc-9");
  b.s.send("params");
  await until(() => b.params().length === 1);
  assert.equal(b.params()[0]!.resume, "jc-9");
  assert.equal(b.params()[0]!.systemPrompt, null);
  assert.equal(b.params()[0]!.instructions, null);
});
