import assert from "node:assert/strict";
import { test } from "node:test";
import type { CenterEndpoint, SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { type RemoteManager, type RemoteRecord } from "../src/remotes.js";
import { createStartedRemotes as createRemoteManager } from "./helpers/started-manager.js";
import { launchWorkerArgsOf } from "../src/worker-args.js";
import type { LaunchInput, ReplyInput, ServerLink } from "../src/server-link.js";
import { createWorkerTracker } from "../src/worker-ws.js";

const WS = "ws://10.0.0.5:7910/ws/worker?token=tok";

function fakeLink() {
  const calls: Array<{ op: string; server: string; arg?: unknown }> = [];
  let fail: string | undefined;
  let onRequest: ((from: string) => void) | undefined;
  let linkUp = true;
  const link: ServerLink = {
    name: "bantou-center-0123456789",
    connect: async () => {},
    launch: async (server: string, i: LaunchInput) => {
      if (fail) throw new Error(fail);
      calls.push({ op: "launch", server, arg: i });
    },
    stop: async (server: string, parentId: string) => {
      if (fail) throw new Error(fail);
      calls.push({ op: "stop", server, arg: parentId });
    },
    reply: async (server: string, i: ReplyInput) => {
      if (fail) throw new Error(fail);
      calls.push({ op: "reply", server, arg: i });
    },
    requestServerInfo: async (server: string) => {
      calls.push({ op: "server-info", server });
    },
    sendCenterInfo: async (server: string, center: CenterEndpoint) => {
      if (fail) throw new Error(fail);
      calls.push({ op: "center-info", server, arg: center });
    },
    connected: () => linkUp,
    onCenterInfoRequest: (fn) => void (onRequest = fn),
    targetOf: async (server: string) => ({ ok: true as const, name: server, peerId: `id-${server}` }),
    serverVersionOf: () => undefined,
    notifyPeer: async () => ({ ok: false, reason: "n/a" }),
    listServers: async () => [],
    bridgeLegacy: async () => {},
    connectKeeping: async () => {},
    peerMarkOf: async () => null,
    hasPeer: async () => null,
    close: async () => {},
  };
  /** server からの center-info の聞き直しが届いた事にする。 */
  const request = (from: string): void => onRequest?.(from);
  return { link, calls, failWith: (m: string | undefined) => (fail = m), request, setLinkUp: (v: boolean) => void (linkUp = v) };
}

function memStore(initial: RemoteRecord[] = []) {
  let saved: RemoteRecord[] = initial;
  return {
    store: { load: async () => structuredClone(saved), save: async (items: RemoteRecord[]) => void (saved = structuredClone(items)) },
    saved: () => saved,
  };
}

function setup(o: { initial?: RemoteRecord[]; servers?: Record<string, string[] | undefined>; ws?: string | undefined; schema?: SchemaDiscovery; center?: () => CenterEndpoint | undefined; workerArgs?: () => string[] | undefined; summaryCheckMs?: number } = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => void (t += ms) };
  const tracker = createWorkerTracker({ now: clock.now, silentMs: 60_000 });
  const fl = fakeLink();
  const mem = memStore(o.initial);
  const events: string[] = [];
  const memoryCalls: string[] = [];
  const logs: string[] = [];
  const manager: RemoteManager = createRemoteManager({
    link: fl.link,
    store: mem.store,
    log: (m) => void logs.push(m),
    tracker,
    wsUrl: () => ("ws" in o ? o.ws : WS),
    ...(o.schema !== undefined ? { schema: () => o.schema } : {}),
    ...(o.center !== undefined ? { center: o.center } : {}),
    ...(o.workerArgs !== undefined ? { workerArgs: o.workerArgs } : {}),
    serversOf: (owner) => o.servers?.[owner],
    memoryEvents: { task: (s, x) => void memoryCalls.push(`task:${s}:${x.capId}:${x.goal}`), reply: (s, x) => void memoryCalls.push(`reply:${s}:${x.capId}:${x.workerId}:${x.text}`) },
    onSummaryChange: (s) => void events.push(s),
    now: clock.now,
    summaryCheckMs: o.summaryCheckMs ?? 0,
  });
  return { manager, tracker, clock, ...fl, mem, events, memoryCalls, logs };
}

test("send: parent-id = cap の名前（<session>-cap）、model 省略は既定、ws を載せる。返り値は送った事だけ。控えが 1 件でき running", async () => {
  const s = setup();
  await s.manager.restore();
  const r = await s.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
  assert.deepEqual(r, { remote_id: "pm1-cap@bantou-server-aaaaaaaaaa", server: "bantou-server-aaaaaaaaaa", sent: true });
  s.tracker.note("pm1-cap");
  const launch = s.calls.find((c) => c.op === "launch");
  assert.deepEqual(launch, { op: "launch", server: "bantou-server-aaaaaaaaaa", arg: { parentId: "pm1-cap", prompt: "do it", ws: WS } });
  assert.equal("model" in (launch as { arg: object }).arg, false, "model を省くと launch に model を入れない");
  const list = s.manager.list({ owner: "pm1" });
  assert.equal(list.length, 1);
  assert.equal(list[0]!.remote_id, "pm1-cap@bantou-server-aaaaaaaaaa");
  assert.equal(list[0]!.server, "bantou-server-aaaaaaaaaa");
  assert.equal(list[0]!.state, "running");
  assert.equal(list[0]!.finishedAt, undefined);
  assert.deepEqual(list[0]!.owners, ["pm1"]);
  assert.equal(s.mem.saved().length, 1);
  assert.ok(s.memoryCalls.some((c) => c === "task:pm1:pm1-cap:do it"));
  assert.deepEqual(s.manager.summary("pm1"), { running: 1, waitingReply: 0 });
});

test("send: schema の指し先が在れば launch に載せる（無ければ schema を入れない）", async () => {
  const schema: SchemaDiscovery = { type: "http", url: "http://10.0.0.5:7910/mcp/schemas", headers: { Authorization: "Bearer x" } };
  const s = setup({ schema });
  await s.manager.restore();
  await s.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
  assert.deepEqual(s.calls.find((c) => c.op === "launch"), { op: "launch", server: "bantou-server-aaaaaaaaaa", arg: { parentId: "pm1-cap", prompt: "do it", ws: WS, schema } });
  const n = setup();
  await n.manager.restore();
  await n.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
  assert.equal("schema" in (n.calls.find((c) => c.op === "launch") as { arg: object }).arg, false);
});

test("send（protocol 2.3.0）: center 共通の設定の workerArgs（引数に分けた物）を launch に載せる。無ければ載せない。launch ごとに引き直す。分けられない値は launch を送らず error", async () => {
  let value: string | undefined = "--settings '{\"a\":1}' --verbose";
  const s = setup({ workerArgs: () => launchWorkerArgsOf(value) });
  await s.manager.restore();
  await s.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
  const launches = () => s.calls.filter((c) => c.op === "launch") as Array<{ arg: Record<string, unknown> }>;
  assert.deepEqual(launches()[0]!.arg, { parentId: "pm1-cap", prompt: "do it", ws: WS, workerArgs: ["--settings", "{\"a\":1}", "--verbose"] });
  // 設定を変えれば、次の launch から変わる（server を出し直さない）
  value = "--add-dir \"/a b\"";
  await s.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
  assert.deepEqual(launches()[1]!.arg.workerArgs, ["--add-dir", "/a b"]);
  // 空・空白だけ・無しは項目ごと載せない
  for (const v of ["", "   ", undefined]) {
    value = v;
    await s.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
    assert.equal("workerArgs" in launches().at(-1)!.arg, false, JSON.stringify(v));
  }
  // 閉じていない引用符は launch を送らない
  value = "--settings '{";
  const before = launches().length;
  await assert.rejects(s.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" }), /workerArgs/);
  assert.equal(launches().length, before);
  // workerArgs を渡さない manager（省略）は載せない
  const n = setup();
  await n.manager.restore();
  await n.manager.send({ owner: "pm1", server: "bantou-server-aaaaaaaaaa", prompt: "do it" });
  assert.equal("workerArgs" in (n.calls.find((c) => c.op === "launch") as { arg: object }).arg, false);
});

test("send: 同じ session × server は 1 件のまま（model は最後の launch の値）。別 server は別の控え", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "one", model: "opus" });
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "two", model: "sonnet" });
  await s.manager.send({ owner: "pm1", server: "srv-b", prompt: "three" });
  const list = s.manager.list({ owner: "pm1" });
  assert.deepEqual(list.map((v) => [v.server, v.model]), [["srv-a", "sonnet"], ["srv-b", undefined]]);
  assert.deepEqual(s.manager.list({ owner: "pm2" }), []);
  // remote_id は parent-id と server の名前の組で一意（parent-id は同じ）
  assert.deepEqual(list.map((v) => v.remote_id), ["pm1-cap@srv-a", "pm1-cap@srv-b"]);
  assert.deepEqual(s.calls.filter((c) => c.op === "launch").map((c) => (c.arg as LaunchInput).parentId), ["pm1-cap", "pm1-cap", "pm1-cap"]);
});

test("send: 不正な入力・ws の宛先が無い・送信失敗は投げ、控えを作らず launch も送らない（失敗時は控え無し）", async () => {
  const s = setup();
  await assert.rejects(() => s.manager.send({ owner: "pm 1", server: "srv", prompt: "x" }), /owner は英数字/);
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "", prompt: "x" }), /server が不正/);
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "srv", prompt: "" }), /prompt が不正/);
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "srv", prompt: "a\0b" }), /prompt が不正/);
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "srv", prompt: "x", model: "-bad" }), /model が不正/);
  assert.equal(s.calls.length, 0);
  s.failWith("send failed");
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "srv", prompt: "x" }), /send failed/);
  assert.deepEqual(s.manager.list(), []);

  const noWs = setup({ ws: undefined });
  await assert.rejects(() => noWs.manager.send({ owner: "pm1", server: "srv", prompt: "x" }), /ws の宛先が決まらない.*候補が 0 個/);
  assert.equal(noWs.calls.length, 0);
});

test("state: ws の最後の書き込みから 60 秒以内は running、無音なら done + finishedAt（最後の書き込みの時刻）。書き込みで running に戻る", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  s.tracker.note("pm1-cap");
  s.clock.advance(59_000);
  assert.equal(s.manager.list()[0]!.state, "running");
  s.clock.advance(1_000);
  const stopped = s.manager.list()[0]!;
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.finishedAt, new Date(1_000_000).toISOString());
  assert.deepEqual(s.manager.summary("pm1"), { running: 0, waitingReply: 0 });
  s.tracker.note("pm1-cap");
  assert.equal(s.manager.list()[0]!.state, "running");
  assert.equal(s.manager.list()[0]!.finishedAt, undefined);
});

test("summary の変化は onSummaryChange で知らせる（running の件数が変わった時だけ）", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  s.tracker.note("pm1-cap");
  assert.deepEqual(s.events, ["pm1"]);
  s.tracker.note("pm1-cap");
  assert.deepEqual(s.events, ["pm1"]);
  s.clock.advance(61_000);
  s.tracker.note("other-cap"); // 変化の確認の契機（周期の確認と同じ経路）
  assert.deepEqual(s.events, ["pm1", "pm1"]);
});

test("stop: stop を送り、その cap の控えと ws の記録を消す。控えが無くても stop は送る", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  const r = await s.manager.stop({ owner: "pm1", server: "srv" });
  assert.deepEqual(r, { remote_id: "pm1-cap@srv", server: "srv", sent: true, forgotten: true });
  assert.deepEqual(s.calls.filter((c) => c.op === "stop"), [{ op: "stop", server: "srv", arg: "pm1-cap" }]);
  assert.deepEqual(s.manager.list(), []);
  assert.equal(s.tracker.lastAt("pm1-cap"), undefined);
  assert.deepEqual(s.mem.saved(), []);
  const again = await s.manager.stop({ owner: "pm1", server: "srv" });
  assert.equal(again.forgotten, false);
  assert.equal(s.calls.filter((c) => c.op === "stop").length, 2);
});

test("stop: 同じ cap の名前で他の server の控えが残る間は、ws の記録を消さない。送信失敗は投げ、控えは残る", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  await s.manager.send({ owner: "pm1", server: "srv-b", prompt: "y" });
  s.tracker.note("pm1-cap");
  await s.manager.stop({ owner: "pm1", server: "srv-a" });
  assert.notEqual(s.tracker.lastAt("pm1-cap"), undefined);
  s.failWith("send failed");
  await assert.rejects(() => s.manager.stop({ owner: "pm1", server: "srv-b" }), /send failed/);
  assert.equal(s.manager.list().length, 1);
});

test("reply: answer / approve / reject を送る。owner 無し（desktop の center_call）は範囲を見ない。不正な入力は投げる", async () => {
  const s = setup({ servers: { pm1: ["srv-a"] } });
  assert.deepEqual(await s.manager.reply({ owner: "pm1", server: "srv-a", session_id: "w-1", order: "answer", content: "yes" }), { server: "srv-a", session_id: "w-1", order: "answer", sent: true });
  await s.manager.reply({ owner: "pm1", server: "srv-a", session_id: "w-1", order: "approve" });
  await s.manager.reply({ server: "srv-zzz", session_id: "w-2", order: "reject" });
  assert.deepEqual(s.calls.filter((c) => c.op === "reply").map((c) => c.arg), [
    { sessionId: "w-1", order: "answer", content: "yes" },
    { sessionId: "w-1", order: "approve" },
    { sessionId: "w-2", order: "reject" },
  ]);
  assert.deepEqual(s.memoryCalls, ["reply:pm1:pm1-cap@srv-a:w-1:yes", "reply:pm1:pm1-cap@srv-a:w-1:approve"]);
  await assert.rejects(() => s.manager.reply({ owner: "pm1", server: "srv-zzz", session_id: "w-1", order: "approve" }), /この session の servers に無い/);
  await assert.rejects(() => s.manager.reply({ owner: "pm1", server: "srv-a", session_id: "", order: "approve" }), /session_id が不正/);
  await assert.rejects(() => s.manager.reply({ owner: "pm1", server: "srv-a", session_id: "w", order: "answer", content: "a\0" }), /content が不正/);
  assert.equal(s.calls.filter((c) => c.op === "reply").length, 3);
});

test("servers の範囲: 範囲外の server への send は error で何も送らず控えも作らない。空配列は何も使わない。名前は完全一致（大文字小文字も区別する）", async () => {
  const s = setup({ servers: { pm1: ["srv-a"], pm2: [] } });
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "ok" });
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "SRV-A", prompt: "x" }), /この session の servers に無い/);
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: "srv-b", prompt: "x" }), /この session の servers に無い: srv-b/);
  await assert.rejects(() => s.manager.send({ owner: "pm2", server: "srv-a", prompt: "x" }), /空 = どの server も使わない/);
  assert.equal(s.calls.filter((c) => c.op === "launch").length, 1);
  assert.deepEqual(s.manager.list().map((v) => v.server), ["srv-a"]);
});

test("list / scopeOf: 範囲を狭めた後の範囲外の自分の cap は既定で出ない。includeOutOfScope で出る。他の session の cap は出ない", async () => {
  const servers: Record<string, string[] | undefined> = {};
  const s = setup({ servers });
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  await s.manager.send({ owner: "pm1", server: "srv-b", prompt: "y" });
  await s.manager.send({ owner: "pm2", server: "srv-b", prompt: "z" });
  servers.pm1 = ["srv-a"];
  assert.deepEqual(s.manager.list({ owner: "pm1" }).map((v) => v.server), ["srv-a"]);
  assert.deepEqual(s.manager.list({ owner: "pm1", includeOutOfScope: true }).map((v) => v.server), ["srv-a", "srv-b"]);
  assert.deepEqual(s.manager.scopeOf("pm1"), { servers: ["srv-a"], out_of_scope: 1 });
  assert.deepEqual(s.manager.scopeOf("pm2"), { servers: undefined, out_of_scope: 0 });
  assert.equal(s.manager.list().length, 3);
  // 範囲外の自分の cap は stop で片付けられる
  const r = await s.manager.stop({ owner: "pm1", server: "srv-b" });
  assert.equal(r.forgotten, true);
});

test("wait: 止まっている cap があれば即返す。動いている間は無音 60 秒で返る（書き込みで延びる）。timeout は running のまま返す", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  s.tracker.note("pm1-cap");
  // 実時間の待ちを短くするため、tracker / manager の時計は進めて待ちを起こす
  const waiting = s.manager.wait({ owner: "pm1", timeoutSec: 600 });
  let settled = false;
  void waiting.then(() => void (settled = true));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false);
  s.clock.advance(30_000);
  s.tracker.note("pm1-cap"); // 書き込み: 無音の起点が延びる
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false);
  s.clock.advance(60_000);
  s.tracker.note("other-cap"); // 起こす
  const v = await waiting;
  assert.equal(v.state, "stopped");
  assert.equal(v.remote_id, "pm1-cap@srv");

  // すでに止まっていれば即返す
  const again = await s.manager.wait({ remote_id: "pm1-cap@srv" });
  assert.equal(again.state, "stopped");

  // 動いている cap は timeout で running のまま返す
  const t = setup();
  await t.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  t.tracker.note("pm1-cap");
  const timeoutRun = t.manager.wait({ owner: "pm1", timeoutSec: 1 });
  t.clock.advance(1_000);
  t.tracker.note("pm1-cap");
  const r = await timeoutRun;
  assert.equal(r.state, "running");
});

test("wait: ws の書き込みを 1 回も見ていない間は返らない（timeout まで）。1 回見た後、60 秒無音で返る", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  const waiting = s.manager.wait({ owner: "pm1", timeoutSec: 600 });
  let settled = false;
  void waiting.then(() => void (settled = true));
  s.clock.advance(120_000);
  s.tracker.note("other-cap"); // 起こす（pm1-cap の書き込みではない）
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, "書き込みを見ていない cap は、60 秒を過ぎても返らない");
  assert.equal(s.manager.list()[0]!.state, "stopped", "remote_list は書き込みが無ければ stopped");
  s.tracker.note("pm1-cap");
  s.clock.advance(60_000);
  s.tracker.note("other-cap");
  const v = await waiting;
  assert.equal(v.state, "stopped");
  assert.equal(v.remote_id, "pm1-cap@srv");
});

test("wait: 対象が無い・owner 無しで remote_id 省略・待っている間に stop された場合は投げる", async () => {
  const s = setup();
  await assert.rejects(() => s.manager.wait({ owner: "pm1" }), /待つ remote が無い/);
  await assert.rejects(() => s.manager.wait({}), /owner/);
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  s.tracker.note("pm1-cap");
  const waiting = s.manager.wait({ owner: "pm1", timeoutSec: 600 });
  const rejected = assert.rejects(() => waiting, /止められた/);
  await new Promise((r) => setTimeout(r, 20));
  await s.manager.stop({ owner: "pm1", server: "srv" });
  await rejected;
});

test("conflictsWith: cap の名前が別の session の控えと同じになる create / rename は拒否。改名元の控えは衝突と見なさない", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  // create: "pm1-cap" の cap の名前は session pm1 が持つ（"pm1" と "pm1-cap" は同じ cap の名前になる）
  assert.match(s.manager.conflictsWith("pm1-cap", "create") ?? "", /別の session（pm1）/);
  assert.equal(s.manager.conflictsWith("pm1", "create"), null);
  assert.equal(s.manager.conflictsWith("pm3", "create"), null);
  // rename: pm1 → pm2 は可。pm9 → pm1 は不可（pm1 の控えが残っている）。pm1 → pm1-cap は改名元なので可
  assert.equal(s.manager.conflictsWith("pm2", "rename", "pm1"), null);
  assert.match(s.manager.conflictsWith("pm1", "rename", "pm9") ?? "", /remote の控えが残っている/);
  assert.equal(s.manager.conflictsWith("pm1-cap", "rename", "pm1"), null);
});

test("renameSession: session と cap の名前（remote_id）を付け替える。件数を返し、0 件なら保存しない", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  await s.manager.send({ owner: "pm1", server: "srv-b", prompt: "y" });
  assert.equal(await s.manager.renameSession("pm1", "pm2"), 2);
  assert.deepEqual(s.manager.list({ owner: "pm2" }).map((v) => [v.session, v.remote_id]), [["pm2", "pm2-cap@srv-a"], ["pm2", "pm2-cap@srv-b"]]);
  assert.deepEqual(s.manager.list({ owner: "pm1" }), []);
  assert.deepEqual(s.mem.saved().map((r) => r.session), ["pm2", "pm2"]);
  assert.equal(await s.manager.renameSession("nobody", "x"), 0);
});

test("restore: 今の規約の控えは復元し、旧 1.x の形式（cap_id が c-…、session の無い共有 cap など）は捨てて保存し直す。旧い欄は引き継がない", async () => {
  const old = [
    { remote_id: "c-0a1b2c3d4e-pm1", session: "pm1", server: "srv-id", serverName: "bantou-server", state: "done", createdAt: "2026-11-01T00:00:00.000Z", pending: [] },
    { remote_id: "c-0a1b2c3d4e", server: "srv-id", serverName: "bantou-server", state: "done", createdAt: "2026-11-01T00:00:00.000Z", pending: [] },
    { remote_id: "pm2-cap@srv-x", session: "pm2", server: "srv-x", serverName: "ignored", model: "opus", state: "running", createdAt: "2026-11-02T00:00:00.000Z", pending: [{}], worker_reports: [{}] },
    { remote_id: "bad", session: "pm 3", server: "srv" },
  ] as unknown as RemoteRecord[];
  const s = setup({ initial: old });
  await s.manager.restore();
  const list = s.manager.list();
  assert.equal(list.length, 1);
  assert.deepEqual({ ...list[0]! }, {
    remote_id: "pm2-cap@srv-x",
    session: "pm2",
    server: "srv-x",
    serverName: "srv-x",
    model: "opus",
    createdAt: "2026-11-02T00:00:00.000Z",
    state: "stopped",
    owners: ["pm2"],
    server_label: "srv-x",
  } as unknown as (typeof list)[number]);
  // 保存し直されている（旧い欄は残らない）
  assert.deepEqual(s.mem.saved(), [{ remote_id: "pm2-cap@srv-x", session: "pm2", server: "srv-x", serverName: "srv-x", model: "opus", createdAt: "2026-11-02T00:00:00.000Z" }]);
});

// -- protocol 2.1.0: center の居場所（launch の center・center-info） -----------------------

const CENTER: CenterEndpoint = { hosts: ["192.168.1.200", "100.64.0.9"], port: 7910, token: "derived" };
const rec = (session: string, server: string): RemoteRecord => ({ remote_id: `${session}-cap@${server}`, session, server, serverName: server, createdAt: "2026-12-01T00:00:00.000Z" });
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

test("center: launch に center（候補の全部）を載せる。ws 1 個も載せたまま。center が決まらない時・省略時は載せない", async () => {
  const s = setup({ center: () => CENTER });
  await s.manager.restore();
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  assert.deepEqual(s.calls.at(-1), { op: "launch", server: "srv-a", arg: { parentId: "pm1-cap", prompt: "x", ws: WS, center: CENTER } });

  const none = setup({ center: () => undefined });
  await none.manager.restore();
  await none.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  assert.deepEqual(none.calls.at(-1), { op: "launch", server: "srv-a", arg: { parentId: "pm1-cap", prompt: "x", ws: WS } });

  const old = setup();
  await old.manager.restore();
  await old.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  assert.equal("center" in (old.calls.at(-1)!.arg as object), false);
});

test("center-info: 起動時（控えを読んだ後）に、控えに在る server へ 1 回ずつ送る（同じ server の控えが複数でも 1 通）。控えが無ければ送らない", async () => {
  const s = setup({ initial: [rec("pm1", "srv-a"), rec("pm2", "srv-a"), rec("pm1", "srv-b")], center: () => CENTER });
  await s.manager.restore();
  await tick();
  assert.deepEqual(s.calls, [
    { op: "center-info", server: "srv-a", arg: CENTER },
    { op: "center-info", server: "srv-b", arg: CENTER },
  ]);
  const empty = setup({ center: () => CENTER });
  await empty.manager.restore();
  await tick();
  assert.deepEqual(empty.calls, []);
});

test("center-info: address の変化は既存の見直し（summaryCheckMs）に相乗りで見つけ、変わった時だけ送り直す。送れない事は握る（log だけ）", async () => {
  let now: CenterEndpoint | undefined = CENTER;
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => now, summaryCheckMs: 5 });
  try {
    await s.manager.restore();
    await tick();
    assert.equal(s.calls.length, 1, "起動時の 1 通");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.calls.length, 1, "変わらなければ送らない");
    // 候補が増えた（後から network が上がった）
    now = { ...CENTER, hosts: ["192.168.1.200", "100.64.0.9", "10.8.0.2"] };
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(s.calls.slice(1), [{ op: "center-info", server: "srv-a", arg: now }]);
    // 候補が無くなった間は送らない。戻ったら送る
    now = undefined;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.calls.length, 2);
    // 全部の送信が失敗した（繋がった後に broker が切れている）時は、知らせた事にしない。送れるようになった後の見直しで送り直す
    s.failWith("send failed");
    now = CENTER;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.calls.length, 2, "失敗している間は届かない");
    assert.equal(s.logs.filter((l) => l.includes("次の見直しで送り直す")).length, 1, "送り直しの間、同じ log を繰り返さない");
    assert.equal(s.logs.filter((l) => l.includes("center-info を送れない")).length, 1);
    s.failWith(undefined);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(s.calls.slice(2), [{ op: "center-info", server: "srv-a", arg: CENTER }], "送れるようになったら 1 回だけ送り直す");
    assert.equal(s.logs.filter((l) => l.includes("center-info の送り直しを終えた（成功 1 / 失敗 0）")).length, 1);
  } finally {
    s.manager.close();
  }
});

test("center-info: broker が答えた上での失敗（名前の重複など）が続いても送り直さない。log は 1 回", async () => {
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => CENTER, summaryCheckMs: 5 });
  try {
    s.failWith('Failed to send: Name "srv-a" is ambiguous (2 peers)');
    await s.manager.restore();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.logs.filter((l) => l.includes("center-info を送る（起動時）")).length, 1);
    assert.equal(s.logs.filter((l) => l.includes("center-info を送れない: to=srv-a")).length, 1);
    assert.equal(s.logs.filter((l) => l.includes("broker は答えた") && l.includes("送り直さない")).length, 1);
    assert.equal(s.logs.filter((l) => l.includes("次の見直しで送り直す")).length, 0);
    s.failWith(undefined);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(s.calls, [], "送り直していない");
  } finally {
    s.manager.close();
  }
});

test("center-info: 送り直しを終える回が失敗（broker が答えた）なら、成功 0 / 失敗 1 と失敗した server を log に出す", async () => {
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => CENTER, summaryCheckMs: 5 });
  try {
    s.failWith("fetch failed");
    await s.manager.restore();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.logs.filter((l) => l.includes("次の見直しで送り直す")).length, 1);
    assert.equal(s.logs.filter((l) => l.includes("center-info を送れない")).length, 1, "送り直しの間は繰り返さない");
    s.failWith('Failed to send: Peer "srv-a" not found (no id or name matches)');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.logs.filter((l) => l.includes("center-info の送り直しを終えた（成功 0 / 失敗 1）")).length, 1);
    assert.equal(s.logs.filter((l) => l.includes("center-info を送れない: to=srv-a") && l.includes("not found")).length, 1);
    assert.deepEqual(s.calls, []);
  } finally {
    s.manager.close();
  }
});

test("center-info: 送り直しの途中で address が前の物へ戻る・候補が無くなると、送り直しを止める。次の変化の log は黙らない", async () => {
  const B: CenterEndpoint = { ...CENTER, hosts: ["10.9.9.9"] };
  const C: CenterEndpoint = { ...CENTER, hosts: ["10.7.7.7"] };
  let now: CenterEndpoint | undefined = CENTER;
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => now, summaryCheckMs: 5 });
  const changes = (): number => s.logs.filter((l) => l.includes("center-info を送る（address の変化）")).length;
  try {
    await s.manager.restore();
    await tick();
    assert.equal(s.calls.length, 1);
    // A → B が全滅（broker に届かない）→ A に戻る
    s.failWith("fetch failed");
    now = B;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(changes(), 1);
    now = CENTER;
    await new Promise((r) => setTimeout(r, 40));
    s.failWith(undefined);
    now = C;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(changes(), 2, "A に戻った後の変化は log に出る");
    assert.deepEqual(s.calls.slice(1), [{ op: "center-info", server: "srv-a", arg: C }]);
    // C → B が全滅 → 候補が無くなる → 戻る
    s.failWith("fetch failed");
    now = B;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(changes(), 3);
    now = undefined;
    await new Promise((r) => setTimeout(r, 40));
    s.failWith(undefined);
    now = B;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(changes(), 4, "候補が無くなった後の変化は log に出る");
    assert.deepEqual(s.calls.slice(2), [{ op: "center-info", server: "srv-a", arg: B }]);
  } finally {
    s.manager.close();
  }
});

test("center-info: 全部の失敗が「宛先が居ない」（broker には届いている）なら送り直さない", async () => {
  let now: CenterEndpoint | undefined = CENTER;
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => now, summaryCheckMs: 5 });
  try {
    s.failWith('Failed to send: Peer "srv-a" not found (no id or name matches)');
    await s.manager.restore();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.logs.filter((l) => l.includes("center-info を送る（起動時）")).length, 1, "見直しのたびに送り直さない");
    assert.equal(s.logs.filter((l) => l.includes("次の見直しで送り直す")).length, 0);
    s.failWith(undefined);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(s.calls, [], "address が変わるまで送らない");
  } finally {
    s.manager.close();
  }
});

test("center-info の聞き直し: 控えに在る server にだけ center 入りで答える。控えに無い名前・候補が無い時は答えない", async () => {
  let now: CenterEndpoint | undefined = CENTER;
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => now });
  await s.manager.restore();
  await tick();
  s.calls.length = 0;
  s.request("srv-a");
  await tick();
  assert.deepEqual(s.calls, [{ op: "center-info", server: "srv-a", arg: CENTER }]);
  s.request("someone-else");
  await tick();
  assert.equal(s.calls.length, 1, "控えに無い名前には派生 token を渡さない");
  now = undefined;
  s.request("srv-a");
  await tick();
  assert.equal(s.calls.length, 1);
});

test("center-info: 起動時に messenger に繋がっていなければ送らず（知らせた事にしない）、繋がった後の見直しで 1 回だけ送る", async () => {
  const s = setup({ initial: [rec("pm1", "srv-a")], center: () => CENTER, summaryCheckMs: 5 });
  try {
    s.setLinkUp(false);
    await s.manager.restore();
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(s.calls, [], "繋がっていない間は送らない");
    assert.equal(s.logs.filter((l) => l.includes("messenger に繋がってから送る")).length, 1, "log は 1 回");
    s.setLinkUp(true);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(s.calls, [{ op: "center-info", server: "srv-a", arg: CENTER }], "繋がった後に 1 回");
    assert.ok(s.logs.some((l) => l.includes("center-info を送る（起動時）")));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s.calls.length, 1);
  } finally {
    s.manager.close();
  }
});

test("launch の host の log: 候補が 2 個以上の時、ws・schema が使う host を 1 行出す（token は出さない）。候補が 1 個・center 無しでは出さない", async () => {
  const s = setup({ center: () => CENTER });
  await s.manager.restore();
  await s.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  const lines = s.logs.filter((l) => l.includes("launch の ws・schema の host"));
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.includes("host: 10.0.0.5（候補 2 個: 192.168.1.200, 100.64.0.9"), lines[0]);
  assert.ok(s.logs.every((l) => !l.includes("token=") && !l.includes("derived")));
  const one = setup({ center: () => ({ ...CENTER, hosts: ["192.168.1.200"] }) });
  await one.manager.restore();
  await one.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  const none = setup();
  await none.manager.restore();
  await none.manager.send({ owner: "pm1", server: "srv-a", prompt: "x" });
  assert.equal([...one.logs, ...none.logs].filter((l) => l.includes("launch の ws・schema の host")).length, 0);
});

// center（実物の server-link + remotes）と server（実物の覚え + 聞き直し: packages/server の centers.ts）を、messenger の代わりの配達でつないだ往復の通数。
test("往復の通数（center の実物 × server の実物）: 起動時の聞き直し → 答え 1 通。同じ中身なら、届かないままでも聞き直さない。center の address の変化で知らせ 1 通 → server は 1 回だけ聞き直せる", async () => {
  const { createServerLink } = await import("../src/server-link.js");
  const { parseServerMessage } = await import("@agent-hand/bantou-protocol");
  const { createCenterAsker, loadCenterBook } = (await import("../../server/server/utils/bantou/centers")) as typeof import("../../server/server/utils/bantou/centers");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "bantou-roundtrip-"));
  const CENTER_NAME = "bantou-center-0123456789";
  const SERVER_NAME = "bantou-server-aaaaaaaaaa";
  // 配達の記録: [向き, order, center の有無]
  const wire: string[] = [];
  let toCenter: ((m: { from_name: string; text: string }) => void) | undefined;
  const book = await loadCenterBook(dir);
  const refreshed: number[] = [];
  const asker = createCenterAsker({
    // server → center（server の daemon は meta 付きの push で送る。版が違う組では先頭に警告行が付く）
    send: async (to) => {
      assert.equal(to, CENTER_NAME);
      wire.push("server→center center-info ask");
      toCenter?.({ from_name: SERVER_NAME, text: `[agent-messenger warning] protocol version mismatch\n${JSON.stringify({ protocol: "bantou", callType: "status", order: "center-info" })}` });
    },
    log: () => {},
  });
  asker.watch(CENTER_NAME, () => void refreshed.push(1));
  // center → server の配達: server の dispatcher と同じ扱い（center-info は覚えを置き換え、変わった時だけ知らせる）
  const client = {
    peer: { id: "center-1" },
    connect: async () => {},
    close: async () => {},
    send: async (to: string, text: string) => {
      const m = parseServerMessage(text);
      wire.push(`center→${to === SERVER_NAME ? "server" : to} ${m?.order}${m?.order === "center-info" ? " info" : ""}`);
      if (m?.order === "center-info" && book.set(CENTER_NAME, m.center)) asker.changed(CENTER_NAME);
      return {};
    },
    onMessage: (h: (m: { from_name: string; text: string }) => void) => {
      toCenter = h;
      return () => void (toCenter = undefined);
    },
  };
  const link = createServerLink({ name: CENTER_NAME, log: () => {}, clientFactory: () => client });
  let now: CenterEndpoint = CENTER;
  const mem = memStore([rec("pm1", SERVER_NAME)]);
  const manager = createRemoteManager({ link, store: mem.store, log: () => {}, tracker: createWorkerTracker(), wsUrl: () => WS, center: () => now, summaryCheckMs: 5 });
  try {
    await link.connect();
    // server は前回の起動で旧い居場所を覚えている
    book.set(CENTER_NAME, { ...CENTER, hosts: ["10.9.9.9"] });
    // center の起動時の知らせ（1 通）
    await manager.restore();
    await tick();
    assert.deepEqual(wire, ["center→server center-info info"]);
    assert.deepEqual(book.get(CENTER_NAME), CENTER);
    assert.equal(refreshed.length, 1, "覚えが変わったので、動いている tracker に知らせる");
    // server の起動時の聞き直し → center の答え（同じ中身）
    wire.length = 0;
    asker.ask(CENTER_NAME, "起動時");
    await tick();
    assert.deepEqual(wire, ["server→center center-info ask", "center→server center-info info"]);
    assert.equal(refreshed.length, 1, "同じ中身なので知らせない");
    // 届かないまま（5 秒ごとの繋ぎ直しのたびに tracker が「全部に繋げない」を言っても）聞き直さない
    wire.length = 0;
    for (let i = 0; i < 20; i++) asker.ask(CENTER_NAME, "候補の全部に繋げない");
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(wire, [], "往復が繰り返されない");
    // center の address が変わった → 見直しで知らせ 1 通。server は覚えを置き換え、以後 1 回だけ聞き直せる
    now = { ...CENTER, hosts: ["192.168.50.7"] };
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(wire, ["center→server center-info info"]);
    assert.equal(refreshed.length, 2);
    wire.length = 0;
    asker.ask(CENTER_NAME, "候補の全部に繋げない");
    asker.ask(CENTER_NAME, "候補の全部に繋げない");
    await tick();
    assert.deepEqual(wire, ["server→center center-info ask", "center→server center-info info"]);
    // 控えに無い server の聞き直しには答えない
    wire.length = 0;
    toCenter?.({ from_name: "bantou-server-zzzzzzzzzz", text: JSON.stringify({ protocol: "bantou", callType: "status", order: "center-info" }) });
    await tick();
    assert.deepEqual(wire, []);
    await book.flush();
  } finally {
    manager.close();
    await link.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("E5 wait: ws がつながっている間は 60 秒を越える無音でも返らない。切れて 15 秒で返る。終わった（ended）close はすぐ返る", async () => {
  const s = setup();
  await s.manager.send({ owner: "pm1", server: "srv", prompt: "x" });
  s.tracker.bind("c1", "pm1-cap");
  s.tracker.note("pm1-cap");
  const waiting = s.manager.wait({ owner: "pm1", timeoutSec: 600 });
  let settled = false;
  void waiting.then(() => void (settled = true));
  s.clock.advance(5 * 60_000);
  s.tracker.note("other-cap"); // 起こす
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, "つながっている間は長い無音で返らない");
  s.tracker.unbind("c1", { ended: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, "猶予の間");
  s.clock.advance(15_000);
  s.tracker.note("other-cap");
  const v = await waiting;
  assert.equal(v.state, "stopped");
  // 終わった close
  s.tracker.bind("c2", "pm1-cap");
  const w2 = s.manager.wait({ owner: "pm1", timeoutSec: 600 });
  await new Promise((r) => setTimeout(r, 30));
  s.tracker.unbind("c2", { ended: true });
  assert.equal((await w2).state, "stopped");
});
