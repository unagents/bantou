import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket } from "ws";
import { attachWorkerWs, createWorkerTracker, parseWorkerLines, tokenMatches, workerHostOf, workerTokenOf, workerWsUrl, WORKER_WS_PATH, SILENT_MS } from "../src/worker-ws.js";

const TOKEN = "test-token-123456";

async function start() {
  const tracker = createWorkerTracker();
  const http: Server = createServer((_req, res) => res.writeHead(404).end());
  const ws = attachWorkerWs(http, { token: TOKEN, tracker, log: () => {} });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  const close = async (): Promise<void> => {
    ws.close();
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  };
  return { tracker, port, close };
}

const open = (url: string): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const s = new WebSocket(url);
    s.once("open", () => resolve(s));
    s.once("error", reject);
    s.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });

const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("tracker: 書き込みから 60 秒以内は running、無音なら stopped。forget で消える。変化は onChange に届く", () => {
  let t = 5_000;
  const tr = createWorkerTracker({ now: () => t });
  assert.equal(tr.silentMs, SILENT_MS);
  assert.equal(tr.stateOf("a-cap"), "stopped");
  assert.equal(tr.lastAt("a-cap"), undefined);
  const seen: string[] = [];
  const off = tr.onChange((id) => void seen.push(id));
  tr.note("a-cap");
  assert.equal(tr.stateOf("a-cap"), "running");
  t += SILENT_MS - 1;
  assert.equal(tr.stateOf("a-cap"), "running");
  t += 1;
  assert.equal(tr.stateOf("a-cap"), "stopped");
  tr.note("a-cap");
  assert.equal(tr.stateOf("a-cap"), "running");
  assert.equal(tr.lastAt("a-cap"), t);
  tr.forget("a-cap");
  assert.equal(tr.stateOf("a-cap"), "stopped");
  off();
  tr.note("b-cap");
  assert.deepEqual(seen, ["a-cap", "a-cap", "a-cap"]);
});

test("parseWorkerLines: 1 行の JSON / 改行区切りの連続を受ける。parent-id・at が不正な行・JSON でない行は捨てる", () => {
  const ok = { "parent-id": "pm1-cap", at: "2026-11-23T13:00:00.000Z" };
  assert.deepEqual(parseWorkerLines(JSON.stringify(ok)), [ok]);
  assert.deepEqual(parseWorkerLines(`${JSON.stringify(ok)}\n${JSON.stringify({ ...ok, "parent-id": "pm2-cap" })}\r\n\n`), [ok, { ...ok, "parent-id": "pm2-cap" }]);
  assert.deepEqual(parseWorkerLines("not json\n[1]\n{}\n"), []);
  assert.deepEqual(parseWorkerLines(JSON.stringify({ "parent-id": "", at: ok.at })), []);
  assert.deepEqual(parseWorkerLines(JSON.stringify({ "parent-id": "a\0b", at: ok.at })), []);
  assert.deepEqual(parseWorkerLines(JSON.stringify({ "parent-id": "x", at: "yesterday" })), []);
  assert.deepEqual(parseWorkerLines(JSON.stringify({ "parent-id": 1, at: ok.at })), []);
});

test("tokenMatches: 一致だけ通す。無い・違う・長さの違うものは通さない", () => {
  assert.equal(tokenMatches(TOKEN, TOKEN), true);
  assert.equal(tokenMatches(null, TOKEN), false);
  assert.equal(tokenMatches("", TOKEN), false);
  assert.equal(tokenMatches(`${TOKEN}x`, TOKEN), false);
});

// interface の差し替え（この機械の実際の address に依らない）
const NO_IFACES = () => ({});
const IFACES = () => ({
  lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
  utun4: [{ address: "100.64.0.9", family: "IPv4", internal: false }],
  en0: [{ address: "192.168.1.200", family: "IPv4", internal: false }, { address: "fe80::1", family: "IPv6", internal: false }],
});

test("workerHostOf: publicHost が在ればそれ、無ければ候補の先頭（特定の bind はその 1 個、wildcard は interface の LAN の address が先）。候補が 0 個は undefined。IPv6 は []", () => {
  assert.equal(workerHostOf({ bind: "127.0.0.1", publicHost: "10.0.0.5", interfaces: IFACES }), "10.0.0.5");
  assert.equal(workerHostOf({ bind: "192.168.1.9", interfaces: IFACES }), "192.168.1.9");
  assert.equal(workerHostOf({ bind: "0.0.0.0", interfaces: NO_IFACES }), undefined);
  assert.equal(workerHostOf({ bind: "0.0.0.0", interfaces: IFACES }), "192.168.1.200", "publicHost が無ければ候補の先頭（LAN が先）");
  assert.equal(workerHostOf({ bind: "0.0.0.0", publicHost: "100.64.0.9", interfaces: IFACES }), "100.64.0.9", "publicHost が在ればそれ");
  assert.equal(workerHostOf({ bind: "127.0.0.1", interfaces: IFACES }), undefined, "loopback で待ち受けていれば interface の address は使わない");
  assert.equal(workerHostOf({ bind: "::1", publicHost: "fd00::5", interfaces: IFACES }), "[fd00::5]");
});

test("workerWsUrl: host は workerHostOf（旧い server 向けの 1 個）。決まらなければ undefined。IPv6 は []、token は encode", () => {
  assert.equal(workerWsUrl({ bind: "127.0.0.1", port: 7910, token: "t", publicHost: "10.0.0.5", interfaces: IFACES }), `ws://10.0.0.5:7910${WORKER_WS_PATH}?token=${workerTokenOf("t")}`);
  assert.equal(workerWsUrl({ bind: "192.168.1.9", port: 7910, token: "a b", interfaces: IFACES }), `ws://192.168.1.9:7910${WORKER_WS_PATH}?token=${workerTokenOf("a b")}`);
  assert.equal(workerWsUrl({ bind: "127.0.0.1", port: 7910, token: "t", interfaces: IFACES }), undefined);
  assert.equal(workerWsUrl({ bind: "localhost", port: 7910, token: "t", interfaces: IFACES }), undefined);
  assert.equal(workerWsUrl({ bind: "0.0.0.0", port: 7910, token: "t", interfaces: NO_IFACES }), undefined);
  assert.equal(workerWsUrl({ bind: "::", port: 7910, token: "t", interfaces: NO_IFACES }), undefined);
  assert.equal(workerWsUrl({ bind: "0.0.0.0", port: 7910, token: "t", interfaces: IFACES }), `ws://192.168.1.200:7910${WORKER_WS_PATH}?token=${workerTokenOf("t")}`);
  assert.equal(workerWsUrl({ bind: "0.0.0.0", port: 7910, token: "t", publicHost: "center.example", interfaces: IFACES }), `ws://center.example:7910${WORKER_WS_PATH}?token=${workerTokenOf("t")}`);
  assert.equal(workerWsUrl({ bind: "::1", port: 7910, token: "t", publicHost: "fd00::5", interfaces: IFACES }), `ws://[fd00::5]:7910${WORKER_WS_PATH}?token=${workerTokenOf("t")}`);
});

test("ws の口: token が合えば接続でき、1 行 = 1 text frame（連続も）で書かれた parent-id の最後の書き込みを記録する", async () => {
  const s = await start();
  try {
    const c = await open(`ws://127.0.0.1:${s.port}${WORKER_WS_PATH}?token=${TOKEN}`);
    c.send(JSON.stringify({ "parent-id": "pm1-cap", at: new Date().toISOString() }));
    await until(() => s.tracker.stateOf("pm1-cap") === "running");
    c.send(`${JSON.stringify({ "parent-id": "pm2-cap", at: new Date().toISOString() })}\n${JSON.stringify({ "parent-id": "pm3-cap", at: new Date().toISOString() })}`);
    await until(() => s.tracker.stateOf("pm2-cap") === "running" && s.tracker.stateOf("pm3-cap") === "running");
    // 不正な行・binary は無視（接続は保たれる）
    c.send("garbage");
    c.send(Buffer.from([1, 2, 3]));
    c.send(JSON.stringify({ "parent-id": "pm4-cap", at: new Date().toISOString() }));
    await until(() => s.tracker.stateOf("pm4-cap") === "running");
    assert.equal(s.tracker.stateOf("garbage"), "stopped");
    c.close();
  } finally {
    await s.close();
  }
});

test("ws の口: Authorization: Bearer でも通る。token が違う・無い・別の path は拒否（401 / 404）して記録しない", async () => {
  const s = await start();
  try {
    await assert.rejects(() => open(`ws://127.0.0.1:${s.port}${WORKER_WS_PATH}?token=wrong-token-123456`), /HTTP 401/);
    await assert.rejects(() => open(`ws://127.0.0.1:${s.port}${WORKER_WS_PATH}`), /HTTP 401/);
    await assert.rejects(() => open(`ws://127.0.0.1:${s.port}/ws/other?token=${TOKEN}`), /HTTP 404/);
    assert.equal(s.tracker.stateOf("pm1-cap"), "stopped");
    const bearer = await new Promise<WebSocket>((resolve, reject) => {
      const c = new WebSocket(`ws://127.0.0.1:${s.port}${WORKER_WS_PATH}`, { headers: { authorization: `Bearer ${TOKEN}` } });
      c.once("open", () => resolve(c));
      c.once("error", reject);
    });
    bearer.send(JSON.stringify({ "parent-id": "pm1-cap", at: new Date().toISOString() }));
    await until(() => s.tracker.stateOf("pm1-cap") === "running");
    bearer.close();
  } finally {
    await s.close();
  }
});

// -- protocol 2.1.0: server の tracker（packages/server の実物）と ws の口をつなぐ ------------------
// 新しい server × 新しい center（center の候補・派生 token）、新しい server × 旧い center（ws 1 個・派生 token）、旧い形の token（center の token そのまま）。

test("互換: server の tracker が、center の候補（届かない候補 + 届く候補）・ws 1 個（派生 token）・旧い形の token のどれでも ws の口に書ける。token が違えば開かない", async () => {
  const { createTracker } = (await import("../../server/server/utils/bantou/tracker")) as typeof import("../../server/server/utils/bantou/tracker");
  const { centerWsUrls } = await import("@agent-hand/bantou-protocol");
  const s = await start();
  const trackers: Array<{ close(): void }> = [];
  try {
    const derived = workerTokenOf(TOKEN);
    const legacyWs = `ws://127.0.0.1:${s.port}${WORKER_WS_PATH}`;
    const write = async (parentId: string, o: { ws: string; urls?: () => string[] }): Promise<void> => {
      const t = createTracker({ parentId, intervalMs: 20, reconnectMs: 50, ...o });
      trackers.push(t);
      const timer = setInterval(() => t.touch(), 10);
      try {
        await until(() => s.tracker.stateOf(parentId) === "running", 5000);
      } finally {
        clearInterval(timer);
      }
    };
    // 新しい server × 新しい center: 候補の先頭は届かない（名前が引けない）。届く候補で開く。ws 1 個（届かない物）は使わない
    await write("new-new-cap", { ws: "ws://127.0.0.1:1/none", urls: () => centerWsUrls({ hosts: ["no-such-host.invalid", "127.0.0.1"], port: s.port, token: derived }) });
    // 新しい server × 旧い center: center の無い launch。ws 1 個（派生 token）が唯一の候補
    await write("new-old-cap", { ws: `${legacyWs}?token=${derived}`, urls: () => [] });
    // 旧い形の token（center の token そのまま）の ws も受ける
    await write("legacy-token-cap", { ws: `${legacyWs}?token=${TOKEN}` });
    // token が違う候補は開かない（別の機械が同じ IP に居ても使わない）。全部に繋げない事を知らせる
    let unreachable = 0;
    const bad = createTracker({ parentId: "bad-cap", ws: "ws://127.0.0.1:1/none", urls: () => centerWsUrls({ hosts: ["127.0.0.1"], port: s.port, token: "wrong-token-123456" }), intervalMs: 20, reconnectMs: 50, onUnreachable: () => void unreachable++ });
    trackers.push(bad);
    bad.touch();
    await until(() => unreachable === 1, 5000);
    assert.equal(s.tracker.stateOf("bad-cap"), "stopped");
  } finally {
    for (const t of trackers) t.close();
    await s.close();
  }
});

// -- E5: ws の接続を実行中の判定に使う --------------------------------------------------------

test("E5 tracker: つながっている間は 60 秒を越える無音でも running。切れたら 15 秒の猶予の後に stopped。旧い server（結び付けなし）は 60 秒の判定のまま", () => {
  let t = 1_000_000;
  const tr = createWorkerTracker({ now: () => t });
  tr.bind("c1", "a-cap");
  t += 10 * 60_000;
  assert.equal(tr.stateOf("a-cap"), "running", "つながっている間の長い無音");
  tr.unbind("c1", { ended: false });
  t += 14_999;
  assert.equal(tr.stateOf("a-cap"), "running", "猶予の間");
  t += 1;
  assert.equal(tr.stateOf("a-cap"), "stopped", "15 秒で止まる");
  // 旧い server: 結び付かない。最後の書き込みから 60 秒
  tr.note("old-cap");
  t += 59_999;
  assert.equal(tr.stateOf("old-cap"), "running");
  t += 1;
  assert.equal(tr.stateOf("old-cap"), "stopped");
  // 最後の書き込みから 60 秒以内に切れた物は、猶予が過ぎても 60 秒までは running
  tr.note("n-cap");
  tr.bind("c2", "n-cap");
  tr.unbind("c2", { ended: false });
  t += 20_000;
  assert.equal(tr.stateOf("n-cap"), "running");
});

test("E5 tracker: 同じ parent-id の ws が複数ある時は 1 つでもつながっていれば running。終わった（ended）close は猶予を待たず stopped", () => {
  let t = 1_000_000;
  const tr = createWorkerTracker({ now: () => t });
  tr.bind("c1", "a-cap");
  tr.bind("c2", "a-cap");
  tr.unbind("c1", { ended: false });
  t += 5 * 60_000;
  assert.equal(tr.stateOf("a-cap"), "running");
  tr.unbind("c2", { ended: true });
  assert.equal(tr.stateOf("a-cap"), "stopped", "終わった worker はすぐ stopped");
  assert.equal(tr.stopAt("a-cap"), t);
  tr.note("a-cap");
  assert.equal(tr.stateOf("a-cap"), "running", "書き込みが来れば戻る");
});

test("E5 ws の口: center を起こし直した後、無音の worker が first line で結び付き running に戻る。つながったまま無音でも running。切れて 15 秒で stopped。終わりの close(1000) はすぐ stopped", async () => {
  let now = 5_000_000;
  const tracker = createWorkerTracker({ now: () => now });
  const http: Server = createServer((_req, res) => res.writeHead(404).end());
  const ws = attachWorkerWs(http, { token: TOKEN, tracker, log: () => {} });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  const url = `ws://127.0.0.1:${port}${WORKER_WS_PATH}?token=${workerTokenOf(TOKEN)}`;
  try {
    assert.equal(tracker.stateOf("w-cap"), "stopped", "起こし直した直後は何も知らない");
    const a = await open(url);
    a.send(JSON.stringify({ "parent-id": "w-cap", at: new Date(now).toISOString() }));
    await until(() => tracker.stateOf("w-cap") === "running");
    now += 10 * 60_000;
    assert.equal(tracker.stateOf("w-cap"), "running", "つながったまま 60 秒を越える無音");
    a.terminate(); // 異常な切れ（close frame 無し）
    await until(() => tracker.stopAt("w-cap") !== Infinity);
    now += 14_000;
    assert.equal(tracker.stateOf("w-cap"), "running");
    now += 1_000;
    assert.equal(tracker.stateOf("w-cap"), "stopped", "切れて 15 秒");
    const b = await open(url);
    b.send(JSON.stringify({ "parent-id": "w-cap", at: new Date(now).toISOString() }));
    await until(() => tracker.stateOf("w-cap") === "running");
    b.close(1000, "done");
    await until(() => tracker.stateOf("w-cap") === "stopped");
  } finally {
    ws.close();
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("E5 ws の口: 相手が消えた half-open（pong が返らない）の ws は ping が 2 回続けて答えられなければ閉じる。答える ws は閉じない", async () => {
  const tracker = createWorkerTracker();
  const http: Server = createServer((_req, res) => res.writeHead(404).end());
  const ws = attachWorkerWs(http, { token: TOKEN, tracker, log: () => {}, pingMs: 30, pingMisses: 2 });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  const url = `ws://127.0.0.1:${port}${WORKER_WS_PATH}?token=${workerTokenOf(TOKEN)}`;
  try {
    const dead = await open(url.replace("ws://", "ws://"));
    (dead as unknown as { _receiver: { removeAllListeners(e: string): void } })._receiver.removeAllListeners("ping"); // pong を返さない
    const alive = await open(url);
    dead.send(JSON.stringify({ "parent-id": "d-cap", at: new Date().toISOString() }));
    alive.send(JSON.stringify({ "parent-id": "l-cap", at: new Date().toISOString() }));
    let deadClosed = false;
    dead.on("close", () => (deadClosed = true));
    await until(() => deadClosed, 1500);
    assert.equal(alive.readyState, WebSocket.OPEN);
    assert.equal(tracker.stateOf("l-cap"), "running");
    alive.close();
  } finally {
    ws.close();
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  }
});
