#!/usr/bin/env node
// Codex agent plugin の pack（dist/pack/codex.mjs）を偽 codex（test/fixtures/fake-codex.mjs）で動かす test。
// node と bun の両方で実行する（package.json の test）。pack が無ければ先に build する。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const packDir = resolve(process.env.BANTOU_CODEX_PACK_DIR ?? join(root, "dist/pack"));
if (!existsSync(join(packDir, "codex.mjs"))) execFileSync("node", [join(root, "scripts/build.mjs")], { stdio: "inherit" });
const fake = join(here, "fixtures/fake-codex.mjs");
// 期待値は snapshot（models.snapshot.json）から取る。pack の manifest が snapshot から作られている事もここで見る
const snapshot = JSON.parse(readFileSync(join(root, "models.snapshot.json"), "utf8"));
const SLUGS = snapshot.models.map((m) => m.slug);
const VALUE = snapshot.defaultModel;
const packManifest = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8"));
const KEY = packManifest.agents.codex.defaultModel;

// plugin の一時 dir（bantou-codex-*）が残らない事を見るため、この test 専用の TMPDIR を使う
const base = mkdtempSync(join(realpathSync(tmpdir()), "bt-codex-test-"));
process.env.TMPDIR = base;

const mod = await import(pathToFileURL(join(packDir, "codex.mjs")).href);

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    failed++;
    console.log(`not ok - ${name}\n${String(e && e.stack ? e.stack : e).split("\n").slice(0, 12).join("\n")}`);
  }
}

const TIMEOUT = Symbol("timeout");
function limit(p, ms) {
  let t;
  return Promise.race([p, new Promise((r) => { t = setTimeout(() => r(TIMEOUT), ms); })]).finally(() => clearTimeout(t));
}

/** pack の model を 1 回動かし、出た message・偽 app-server の log・失敗を返す */
async function run(prompt, extra = {}, extraEnv = {}, onMessage) {
  const dir = mkdtempSync(join(base, "run-"));
  const log = join(dir, "log.jsonl");
  const env = { PATH: process.env.PATH ?? "", HOME: dir, BANTOU_CODEX_PATH: fake, FAKE_LOG: log, FAKE_STATE: dir, ...extraEnv };
  const model = mod[KEY]({ env, cwd: dir, ...extra });
  const messages = [];
  let error = null;
  let it = null;
  try {
    it = model.query({ prompt })[Symbol.asyncIterator]();
    while (true) {
      const n = await limit(it.next(), 15000);
      if (n === TIMEOUT) {
        error = new Error("timeout: 15 秒 message が出なかった");
        await limit(Promise.resolve(it.return?.()).catch(() => undefined), 20000);
        break;
      }
      if (n.done) break;
      messages.push(n.value);
      if (onMessage) await onMessage(n.value, model);
    }
  } catch (e) {
    error = e;
  }
  let logs = [];
  try { logs = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { /* 起動前に失敗した時は log が無い */ }
  return {
    dir, messages, logs, error,
    results: messages.filter((m) => m.kind === "result"),
    notices: messages.filter((m) => m.kind === "notice").map((m) => m.code),
    states: messages.filter((m) => m.kind === "status").map((m) => m.state),
    call: (method) => logs.find((l) => l.method === method),
  };
}

const okResult = (r, finalText, sessionId = "th-1") => {
  assert.equal(r.error, null, String(r.error));
  assert.equal(r.results.length, 1, JSON.stringify(r.messages));
  assert.equal(r.results[0].type, "success");
  assert.equal(r.results[0].finalText, finalText);
  assert.equal(r.results[0].sessionId, sessionId);
};

await test("export: 別名を含む manifest の key がすべて出ていて、未知の key は出ていない", async () => {
  const manifest = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8"));
  const keys = manifest.agents.codex.models.map((m) => m.key);
  const models = manifest.agents.codex.models;
  assert.deepEqual([...new Set(models.map((m) => m.value))].sort(), [...SLUGS].sort());
  for (const slug of SLUGS) assert.equal(models.find((m) => m.key === slug)?.value, slug, slug);
  assert.equal(models.find((m) => m.key === KEY)?.value, VALUE);
  assert.ok(SLUGS.includes(VALUE));
  assert.ok(!keys.some((k) => k.includes("5.4")), keys.join(","));
  for (const k of keys) assert.equal(typeof mod[k], "function", k);
  assert.ok(keys.includes(manifest.agents.codex.defaultModel));
  for (const k of ["GPT-9", "gpt5.4", "GPT-5.4", "gpt-5.4", "GPT-5.4 ", "codex", "Sonnet", "sonnet"]) assert.equal(mod[k], undefined, k);
  // 関数の export は manifest の key だけ
  const fns = Object.keys(mod).filter((k) => typeof mod[k] === "function" && k !== "default").sort();
  assert.deepEqual(fns, [...keys].sort());
});

await test("別名: slug の key でも同じ value が turn/start の model になる", async () => {
  const dir = mkdtempSync(join(base, "alias-"));
  const log = join(dir, "log.jsonl");
  const env = { PATH: process.env.PATH ?? "", HOME: dir, BANTOU_CODEX_PATH: fake, FAKE_LOG: log, FAKE_STATE: dir };
  const results = [];
  const it = mod[VALUE]({ env, cwd: dir }).query({ prompt: "hello" })[Symbol.asyncIterator]();
  while (true) {
    const n = await limit(it.next(), 15000);
    assert.notEqual(n, TIMEOUT, "timeout");
    if (n.done) break;
    if (n.value.kind === "result") results.push(n.value);
  }
  assert.equal(results.length, 1);
  assert.equal(results[0].type, "success");
  const logs = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const turn = logs.find((l) => l.method === "turn/start");
  assert.ok(turn, "turn/start が無い");
  assert.ok(JSON.stringify(turn).includes(JSON.stringify(VALUE)), JSON.stringify(turn).slice(0, 300));
});

await test("export: manifest の model の key が関数として出ている", async () => {
  assert.equal(typeof mod[KEY], "function");
  assert.equal(typeof mod[VALUE], "function");
});

await test("1 turn: thread/start の後に発言が届き、result が 1 件出る", async () => {
  const r = await run("hello");
  okResult(r, "echo:hello");
  assert.ok(r.messages.every((m) => m.sessionId === "th-1"), JSON.stringify(r.messages));
  const start = r.call("thread/start");
  assert.ok(start, "thread/start が無い");
  assert.equal(start.params.model, VALUE);
  assert.equal(start.params.cwd, r.dir);
  assert.equal(start.params.approvalPolicy, "untrusted");
  assert.equal(start.params.sandbox, "workspace-write");
  assert.equal(r.call("thread/resume"), undefined);
  // idle → running → （result）→ idle → stopped
  assert.deepEqual(r.states.slice(0, 2), ["idle", "running"]);
  assert.equal(r.states.at(-1), "stopped");
  assert.ok(r.messages.findIndex((m) => m.kind === "result") > r.messages.findIndex((m) => m.state === "running"));
});

await test("model: manifest の value が turn/start の model になる", async () => {
  const r = await run("MODEL");
  okResult(r, `model:${VALUE}`);
  assert.equal(r.call("turn/start").params.model, VALUE);
});

await test("複数 turn: 入力ごとに result が 1 件ずつ出る", async () => {
  async function* inputs() { yield { text: "a" }; yield { text: "b" }; }
  const r = await run(inputs());
  assert.equal(r.error, null, String(r.error));
  assert.deepEqual(r.results.map((x) => x.finalText), ["echo:a", "echo:b"]);
  assert.equal(r.logs.filter((l) => l.method === "thread/start").length, 1);
  assert.equal(r.logs.filter((l) => l.method === "turn/start").length, 2);
});

await test("resume: thread/resume に id が渡り、最初の message からその id で出る", async () => {
  // 偽 app-server は turn の知らせを th-1 で出すので、resume する id も th-1 にする
  const r = await run("hello", { resume: "th-1" });
  okResult(r, "echo:hello");
  assert.equal(r.call("thread/start"), undefined);
  assert.equal(r.call("thread/resume").params.threadId, "th-1");
  assert.ok(r.messages.every((m) => m.sessionId === "th-1"));
});

await test("sessionId の指定は起動前に失敗する", async () => {
  const r = await run("hello", { sessionId: "sess-opt" });
  assert.match(String(r.error), /sessionId/);
  assert.equal(r.logs.length, 0);
});

await test("sandbox: true は起動前に失敗する", async () => {
  const r = await run("hello", { sandbox: true });
  assert.match(String(r.error), /sandbox/);
  assert.equal(r.logs.length, 0);
});

await test("systemPrompt の文字列・outputFormat は起動前に失敗する", async () => {
  assert.match(String((await run("hello", { systemPrompt: "x" })).error), /systemPrompt/);
  assert.match(String((await run("hello", { outputFormat: { type: "json_schema", schema: {} } })).error), /outputFormat/);
});

await test("codex の path が実行できない時は失敗する", async () => {
  const r = await run("hello", {}, { BANTOU_CODEX_PATH: "/no/such/codex" });
  assert.ok(r.error, "失敗していない");
  assert.equal(r.messages.length, 0);
});

await test("codex の版が古い時は失敗する", async () => {
  // 版の検査（--version）は plugin の process の env で動く
  process.env.BANTOU_FAKE_CODEX_VERSION = "0.100.0";
  try {
    const r = await run("hello");
    assert.ok(r.error, "失敗していない: " + JSON.stringify(r.results));
    assert.equal(r.call("thread/start"), undefined);
  } finally {
    delete process.env.BANTOU_FAKE_CODEX_VERSION;
  }
});

await test("承認: canUseTool の allow が accept になる", async () => {
  const calls = [];
  const r = await run("ASK", { canUseTool: (toolName, input, info) => { calls.push({ toolName, input, info }); return { behavior: "allow", updatedInput: input }; } });
  okResult(r, 'ask:{"decision":"accept"}');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, "Bash");
  assert.equal(calls[0].input.command, "ls");
  assert.equal(typeof calls[0].info.toolUseId, "string");
  assert.ok(r.states.includes("waiting_ask"));
  assert.ok(!r.notices.includes("can_use_tool_missing"));
});

await test("承認: canUseTool の deny が decline になる", async () => {
  const r = await run("ASK", { canUseTool: () => ({ behavior: "deny", message: "no" }) });
  okResult(r, 'ask:{"decision":"decline"}');
});

await test("承認: allow でも deny でもない戻り値・例外は decline になる", async () => {
  okResult(await run("ASK", { canUseTool: () => ({ behavior: "maybe" }) }), 'ask:{"decision":"decline"}');
  okResult(await run("ASK", { canUseTool: () => { throw new Error("boom"); } }), 'ask:{"decision":"decline"}');
});

await test("承認: canUseTool が無ければ decline にし、notice で知らせる", async () => {
  const r = await run("ASK");
  okResult(r, 'ask:{"decision":"decline"}');
  assert.ok(r.notices.includes("can_use_tool_missing"));
});

await test("質問: updatedInput.answers が答えになる", async () => {
  const r = await run("ASKQ", { canUseTool: (t, input) => ({ behavior: "allow", updatedInput: { ...input, answers: { "Pick?": "a" } } }) });
  okResult(r, 'ask:{"answers":{"q1":{"answers":["a"]}}}');
});

await test("abort: 動いている turn が aborted の result で終わる", async () => {
  let asked = false;
  const r = await run("SLOW", {}, {}, async (m, model) => {
    if (asked || m.kind !== "status" || m.state !== "running") return;
    asked = true;
    // turn の id が分かるまで少し待つ（それまでの中断は実行部が受けない）
    setTimeout(() => { void Promise.resolve(model.abort()).catch(() => undefined); }, 500);
  });
  assert.equal(r.error, null, String(r.error));
  assert.equal(r.results.length, 1, JSON.stringify(r.messages));
  assert.equal(r.results[0].type, "aborted");
  assert.ok(r.call("turn/interrupt"), "turn/interrupt が無い");
});

await test("abort→継続: abort した turn の後、同じ query の次の入力が success で終わる", async () => {
  let asked = false;
  async function* inputs() { yield { text: "SLOW" }; yield { text: "b" }; }
  const r = await run(inputs(), {}, {}, async (m, model) => {
    if (asked || m.kind !== "status" || m.state !== "running") return;
    asked = true;
    setTimeout(() => { void Promise.resolve(model.abort()).catch(() => undefined); }, 500);
  });
  assert.equal(r.error, null, String(r.error));
  assert.deepEqual(r.results.map((x) => x.type), ["aborted", "success"], JSON.stringify(r.results));
  assert.equal(r.results[1].finalText, "echo:b");
  assert.ok(r.results.every((x) => x.sessionId === "th-1"));
  assert.equal(r.logs.filter((l) => l.method === "thread/start").length, 1);
  assert.equal(r.logs.filter((l) => l.method === "turn/start").length, 2);
  assert.equal(r.logs.filter((l) => l.method === "turn/interrupt").length, 1);
});

await test("codex が turn の途中で落ちても result が 1 件出て終わる", async () => {
  const r = await run("DIE");
  assert.equal(r.results.length, 1, JSON.stringify(r.messages));
  assert.notEqual(r.results[0].type, "success");
  assert.ok(r.results[0].error && typeof r.results[0].error.code === "string");
});

await test("許可の項目: codex で適用しない物は notice で知らせる", async () => {
  const r = await run("hello", { permissionMode: "acceptEdits", allowedTools: ["Bash(ls:*)"], disallowedTools: ["Write"] });
  okResult(r, "echo:hello");
  assert.ok(r.notices.includes("permission_policy_ignored"), JSON.stringify(r.notices));
});

await test("systemPrompt の preset: append だけを渡し、notice で知らせる", async () => {
  const r = await run("hello", { systemPrompt: { type: "preset", preset: "claude_code", append: "APPENDED" } });
  okResult(r, "echo:hello");
  assert.ok(r.notices.includes("system_prompt_preset"));
  assert.ok(JSON.stringify(r.logs).includes("APPENDED"), "append が codex へ渡っていない");
});

await test("画像: blocks の image が turn/start の input に載る", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const r = await run([{ type: "text", text: "hello" }, { type: "image", mediaType: "image/png", data: png }]);
  okResult(r, "echo:hello");
  const input = r.call("turn/start").params.input;
  assert.ok(input.some((x) => x.type !== "text"), JSON.stringify(input));
});

await test("attachments は result の error で終える", async () => {
  async function* inputs() { yield { text: "hello", attachments: [{ id: "a1" }] }; }
  const r = await run(inputs());
  assert.equal(r.results.length, 1, JSON.stringify(r.messages));
  assert.equal(r.results[0].type, "error");
  assert.equal(r.results[0].error.code, "attachments_unsupported");
  assert.equal(r.call("turn/start"), undefined);
});

await test("一時 dir（bantou-codex-*）が残らない", async () => {
  assert.deepEqual(readdirSync(base).filter((n) => n.startsWith("bantou-codex-")), []);
});

rmSync(base, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
