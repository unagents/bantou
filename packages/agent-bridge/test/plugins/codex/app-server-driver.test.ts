/**
 * codex の app-server の driver（src/conversation/codex-app-server-driver.ts、計画の単位 X1）の test。
 * 本物の codex は起こさない。偽の app-server（test/codex/fixtures/fake-codex-app-server.mjs（agent-bridge/plugins））を node で起こす。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fallbackReply, startCodexAppServer, type CodexAppServerDriverOptions } from "../../../src/plugins/codex/app-server-driver.ts";
import type { JsonRpcNotification } from "../../../src/plugins/codex/app-server-types.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));

function run(mode: string, extra: Partial<CodexAppServerDriverOptions> = {}) {
  const notes: JsonRpcNotification[] = [];
  const unknown: string[] = [];
  const d = startCodexAppServer({
    codexPath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: mode },
    onNotification: (n) => notes.push(n),
    onUnknownLine: (l) => unknown.push(l),
    ...extra,
  });
  const waitNote = (method: string) =>
    new Promise<JsonRpcNotification>((resolve) => {
      const t = setInterval(() => {
        const n = notes.find((x) => x.method === method);
        if (n) {
          clearInterval(t);
          resolve(n);
        }
      }, 5);
    });
  return { d, notes, unknown, waitNote };
}

const INIT = { clientInfo: { name: "bantou", version: "0" } };

test("initialize の往復の後に initialized を送り、未知の通知と JSON でない行も渡す", async () => {
  const { d, unknown, waitNote } = run("normal");
  const r = await d.initialize(INIT);
  assert.deepEqual(r, { ok: true, result: { userAgent: "fake/0.177.4", extra: 1 } });
  await waitNote("fake/initializedSeen");
  assert.deepEqual((await waitNote("brand/newNotification")).params, { x: 1 });
  assert.deepEqual(unknown, ["not json"]);
  await d.stop();
});

test("request と response を id で対応づけ、通知（thread/started）を渡す。error の response は kind error", async () => {
  const { d, waitNote } = run("normal");
  await d.initialize(INIT);
  const [a, b] = await Promise.all([d.threadStart({ cwd: "/x" }), d.request("model/list", {})]);
  assert.ok(a.ok && a.result.thread.id === "th-1");
  assert.deepEqual(b, { ok: true, result: { echo: "model/list" } });
  assert.equal((await waitNote("thread/started")).params && (await waitNote("thread/started")).method, "thread/started");
  const i = await d.turnInterrupt({ threadId: "th-1", turnId: "tu-x" });
  assert.deepEqual(i, { ok: false, kind: "error", method: "turn/interrupt", error: { code: -32000, message: "no turn", data: undefined } });
  assert.equal(d.pendingCount, 0);
  await d.stop();
});

test("答えが来なければ timeout", async () => {
  const { d } = run("normal");
  const r = await d.request("silent", {}, { timeoutMs: 100 });
  assert.deepEqual(r, { ok: false, kind: "timeout", method: "silent" });
  assert.equal(d.pendingCount, 0);
  await d.stop();
});

test("process が終わると待ちは全部 exited で解け、以後の request も exited", async () => {
  const { d } = run("normal");
  const waits = [d.request("silent"), d.request("silent")];
  void d.request("die");
  const rs = await Promise.all(waits);
  for (const r of rs) assert.equal(r.ok === false && r.kind, "exited");
  assert.equal(d.exited?.code, 5);
  assert.deepEqual(await d.request("x"), { ok: false, kind: "exited", method: "x" });
});

test("server からの許可の request は handler に渡り、答えが response で返る", async () => {
  const seen: string[] = [];
  const { d, waitNote } = run("normal", {
    onServerRequest: async (req) => {
      seen.push(`${String(req.id)} ${req.method}`);
      return { result: { decision: "acceptForSession" } };
    },
  });
  await d.initialize(INIT);
  const t = await d.turnStart({ threadId: "th-1", input: [{ type: "text", text: "hi", text_elements: [] }], effort: "low" });
  assert.ok(t.ok && t.result.turn.id === "tu-1");
  const done = await waitNote("turn/completed");
  assert.deepEqual(done.params, { approval: { decision: "acceptForSession" }, initialized: true });
  assert.deepEqual(seen, ["srv-1 item/commandExecution/requestApproval"]);
  assert.equal(d.incomingCount, 0);
  await d.stop();
});

test("handler が無い時、許可は decline で返り、未知の request は error で返る", async () => {
  const { d, waitNote } = run("normal");
  await d.turnStart({ threadId: "th-1", input: [] });
  assert.deepEqual((await waitNote("turn/completed")).params, { approval: { decision: "decline" }, initialized: false });
  await d.request("ask-unknown");
  const ans = (await waitNote("fake/unknownAnswered")).params as { error?: { code: number } };
  assert.equal(ans.error?.code, -32603);
  await d.stop();
});

test("handler が投げた時も decline で返る", async () => {
  const { d, waitNote } = run("normal", {
    onServerRequest: () => {
      throw new Error("boom");
    },
  });
  await d.turnStart({ threadId: "th-1", input: [] });
  assert.deepEqual((await waitNote("turn/completed")).params, { approval: { decision: "decline" }, initialized: false });
  await d.stop();
});

test("fallbackReply: fileChange は decline、他は error", () => {
  assert.deepEqual(fallbackReply("item/fileChange/requestApproval", "x"), { result: { decision: "decline" } });
  assert.ok("error" in fallbackReply("item/tool/requestUserInput", "x"));
});

test("停止: stdin を閉じれば終わる", async () => {
  const { d } = run("normal");
  const e = await d.stop();
  assert.deepEqual(e, { code: 0, signal: null });
});

test("停止: stdin を閉じても終わらなければ SIGTERM（group へ）", async () => {
  const { d } = run("ignore-close", { closeGraceMs: 100, killGraceMs: 2000 });
  await d.request("x"); // 起動を待つ
  const e = await d.stop();
  assert.equal(e.signal, "SIGTERM");
});

test("停止: SIGTERM も無視すれば SIGKILL", async () => {
  const { d } = run("ignore-term", { closeGraceMs: 50, killGraceMs: 100 });
  await d.request("x");
  const e = await d.stop();
  assert.equal(e.signal, "SIGKILL");
});

test("送信: 子が stdin だけを閉じて生きている時、request は timeout を待たず not_sent、stop は SIGTERM で解ける", async () => {
  const { d, waitNote } = run("stdin-closed", { closeGraceMs: 50, killGraceMs: 2000, defaultTimeoutMs: 300 });
  await waitNote("fake/stdinClosed");
  const r = await d.request("turn/start", { threadId: "t" });
  const n = d.notify("initialized");
  const exited = d.exited;
  const e = await d.stop();
  assert.deepEqual(r, { ok: false, kind: "not_sent", method: "turn/start" });
  assert.equal(n, false);
  assert.equal(exited, null, "子は生きている");
  assert.equal(e.signal, "SIGTERM");
});
