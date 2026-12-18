/**
 * JAI の橋の driver（src/agents/jai/driver.ts）の test。偽の橋（fixtures/fake-jai-bridge.mjs）だけを起こす。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { startJaiBridge, type JaiBridgeDriver, type JaiBridgeDriverOptions, type JaiBridgeExit } from "../src/agents/jai/driver.js";
import type { JaiHostEvent, JaiHostRequest } from "../src/agents/jai/protocol.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-jai-bridge.mjs", import.meta.url));
const drivers: JaiBridgeDriver[] = [];
after(async () => {
  for (const d of drivers) await d.stop();
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

function start(mode = "normal", extra: Partial<JaiBridgeDriverOptions> = {}) {
  const events: JaiHostEvent[] = [];
  const requests: JaiHostRequest[] = [];
  const unknown: string[] = [];
  const invalid: (string | null)[] = [];
  const errors: string[] = [];
  const exits: JaiBridgeExit[] = [];
  const spawnErrors: Error[] = [];
  const logs: string[] = [];
  const d = startJaiBridge({
    bridgePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: mode },
    onEvent: (e) => events.push(e),
    onRequest: (r) => requests.push(r),
    onUnknownType: (t) => unknown.push(t),
    onInvalid: (t) => invalid.push(t),
    onProtocolError: (c) => errors.push(c),
    onExit: (e) => exits.push(e),
    onError: (e) => spawnErrors.push(e),
    log: (m) => logs.push(m),
    ...extra,
  });
  drivers.push(d);
  const types = () => events.map((e) => e.type);
  const count = (type: string) => types().filter((x) => x === type).length;
  return { d, events, requests, unknown, invalid, errors, exits, spawnErrors, logs, types, count };
}

const START = { mode: "stream", config: { agent: "ag-1", cwd: process.cwd(), builtinTools: true, mcpServers: {}, subagents: {} }, appTools: [], hasCanUseTool: true };

/** hello と start まで済ませる。 */
async function boot(mode = "normal", extra: Partial<JaiBridgeDriverOptions> = {}) {
  const t = start(mode, extra);
  assert.equal((await t.d.hello()).ok, true);
  assert.deepEqual(await t.d.request("start", START), { ok: true, result: { sessionId: "jc-1" } });
  return t;
}

const say = (t: { d: JaiBridgeDriver }, id: string, text: string) => t.d.request("input", { id, text, delivery: "next" });

test("hello: 版が返る。stderr の本文は log に出ない", async () => {
  const t = start();
  assert.deepEqual(await t.d.hello(), { ok: true, hello: { hostVersion: "fake-0.1", protocolVersion: 1, capabilities: [] } });
  await until(() => t.logs.some((l) => l.includes("stderr")));
  assert.ok(!t.logs.some((l) => l.includes("diagnostics")));
  assert.deepEqual(t.events, []);
  assert.deepEqual(await t.d.stop(), { code: 0, signal: null });
});

test("hello: 話せない版は unsupported_protocol、答えが無ければ timeout", async () => {
  const old = start("old-protocol");
  assert.deepEqual(await old.d.hello(), { ok: false, kind: "unsupported_protocol" });
  const wrong = start("wrong-version");
  assert.deepEqual(await wrong.d.hello(), { ok: false, kind: "unsupported_protocol", protocol: 2 });
  const silent = start("no-hello");
  assert.deepEqual(await silent.d.hello({ timeoutMs: 150 }), { ok: false, kind: "timeout" });
});

test("hello → start → input: event が順に届く。橋のエラーの答えは code つきで返る", async () => {
  const t = await boot();
  assert.deepEqual(await say(t, "u1", "hi"), { ok: true, result: {} });
  await until(() => t.count("run.completed") === 1);
  assert.deepEqual(t.types(), ["query.ready", "run.started", "turn.started", "text.delta", "text.delta", "run.completed"]);
  assert.deepEqual(t.events[0], { type: "query.ready", sessionId: "jc-1" });
  assert.deepEqual(t.events.at(-1), { type: "run.completed", runId: "r-1", seq: 4, inputIds: ["u1"], text: "echo hi" });
  assert.deepEqual(await say(t, "u1", "again"), { ok: false, kind: "error", code: "duplicateId", message: "dup" });
  assert.deepEqual(t.requests, []);
});

test("橋の request（permission.request）は onRequest に渡り、respond / respondError が橋に届く", async () => {
  const t = await boot();
  await say(t, "u1", "ask");
  await until(() => t.requests.length === 1);
  const r = t.requests[0]!;
  assert.equal(r.method, "permission.request");
  if (r.method !== "permission.request") return;
  assert.deepEqual(r.params, { runId: "r-1", callId: "c-1", approvalId: "a-1", generation: 1, toolName: "shell", args: { command: "rm x" }, preview: "rm x" });
  assert.equal(t.d.respond(r.id, { approvalId: "a-1", generation: 1, behavior: "allow" }), true);
  await until(() => t.count("run.completed") === 1);
  assert.ok(t.events.some((e) => e.type === "tool.finished" && e.callId === "c-1" && e.outcome === "ok"));
  assert.ok(t.events.some((e) => e.type === "run.completed" && e.text === "allowed"));
  await say(t, "u2", "ask");
  await until(() => t.requests.length === 2);
  assert.equal(t.d.respondError(t.requests[1]!.id, "internal", "no"), true);
  await until(() => t.count("run.completed") === 2);
  assert.ok(t.events.some((e) => e.type === "tool.finished" && e.callId === "c-2" && e.outcome === "denied"));
});

test("知らない type・method は読み飛ばし、形の違う物は onInvalid に名前だけ渡して続ける", async () => {
  const t = await boot();
  await say(t, "u1", "unknown");
  await until(() => t.count("run.completed") === 1);
  assert.deepEqual(t.unknown, ["brand.new", "brand.method"]);
  await say(t, "u2", "malformed");
  await until(() => t.count("run.completed") === 2);
  assert.deepEqual(t.invalid, ["tool.started"]);
  assert.ok(t.events.some((e) => e.type === "run.completed" && e.text === "after malformed"));
  assert.deepEqual(t.errors, []);
  assert.equal(t.d.exited, null);
});

test("JSON でない行・frame の形でない行は fail closed: onProtocolError を 1 回呼び、橋を止める", async () => {
  const t = await boot();
  void say(t, "u1", "bad");
  await until(() => t.d.exited !== null);
  assert.equal(t.errors.length, 1);
  assert.equal(t.exits.length, 1);
  assert.equal(t.d.writable, false);
  assert.deepEqual(await t.d.request("interrupt"), { ok: false, kind: "exited" });
  assert.deepEqual(await t.d.hello(), { ok: false, kind: "exited" });
  const f = await boot();
  void say(f, "u1", "badframe");
  await until(() => f.d.exited !== null);
  assert.deepEqual(f.errors, ["invalid_object"]);
});

test("止める: close も stdin の終わりも SIGTERM も聞かない橋は SIGKILL で止まる", async () => {
  const t = start("ignore-term", { closeGraceMs: 100, killGraceMs: 100 });
  assert.equal((await t.d.hello()).ok, true);
  const e = await t.d.stop();
  assert.equal(e.signal, "SIGKILL");
  assert.deepEqual(t.exits, [e]);
});

test("橋が終わる: onExit が来て、待っていた request は exited", async () => {
  const t = start("no-hello");
  const p = t.d.hello();
  await t.d.stop();
  assert.deepEqual(await p, { ok: false, kind: "exited" });
  const die = await boot();
  void say(die, "u1", "die");
  await until(() => die.exits.length === 1);
  assert.equal(die.exits[0]!.code, 7);
  const soon = start("exit-soon");
  await until(() => soon.exits.length === 1);
  assert.equal(soon.exits[0]!.code, 3);
});

test("起こせない実行 file: onError が来て、送れず、stop は返る", async () => {
  const t = start("normal", { bridgePath: fileURLToPath(new URL("./fixtures/no-such-jai-bridge", import.meta.url)), prefixArgs: [] });
  await until(() => t.d.exited !== null);
  assert.equal(t.spawnErrors.length, 1);
  assert.equal(t.d.pid, undefined);
  assert.equal(t.d.writable, false);
  assert.equal(t.d.respond("h-1", {}), false);
  assert.deepEqual(await t.d.hello(), { ok: false, kind: "exited" });
  assert.deepEqual(await t.d.stop(), { code: null, signal: null });
});
