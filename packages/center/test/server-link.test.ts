import assert from "node:assert/strict";
import { test } from "node:test";
import { MESSENGER_PROTOCOL, isLaunchMessage, isServerMessage } from "@agent-hand/bantou-protocol";
import { resolveBroker } from "@unagents/messenger-client";
import { brokerOptions, createServerLink, withDefaultPort, isNameConflict, MAX_PARALLEL_REPLY_TIMEOUT_MS, stripWarning, type LinkClient, type LinkInbound, type LinkMeta, type LinkPeer } from "../src/server-link.js";
import { waitUntil } from "./helpers/wait-until.js";

class FakeClient implements LinkClient {
  sent: Array<{ to: string; text: string; delivery?: string; meta?: LinkMeta }> = [];
  peers: LinkPeer[] | undefined = [];
  listCalls: Array<{ scope?: string; filter?: unknown }> = [];
  handler: Parameters<LinkClient["onMessage"]>[0] = () => {};
  failConnect = false;
  failSend = false;
  closed = false;
  name = "";
  peer = { id: "center-1" };
  async connect(): Promise<void> {
    if (this.failConnect) throw new Error("name already taken");
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  async send(to: string, text: string, delivery?: "pull" | "push", meta?: LinkMeta): Promise<unknown> {
    if (this.failSend) throw new Error("send failed");
    this.sent.push({ to, text, ...(delivery ? { delivery } : {}), ...(meta ? { meta } : {}) });
    return {};
  }
  async listPeers(scope?: "all" | "host" | "directory" | "repo", filter?: unknown): Promise<LinkPeer[]> {
    this.listCalls.push({ scope, filter });
    if (!this.peers) throw new Error("BROKER_UNSUPPORTED");
    return this.peers;
  }
  onMessage(h: Parameters<LinkClient["onMessage"]>[0]): () => void {
    this.handler = h;
    return () => {
      this.handler = () => {};
    };
  }
  inbound(m: Partial<LinkInbound> & { text: string }): void {
    void this.handler({ from_name: "bantou-server-aaaaaaaaaa", ...m });
  }
}

/** peers = null: broker が peer の列挙に対応していない（listPeers が投げる）。 */
function setup(peers: LinkPeer[] | null = []) {
  const client = new FakeClient();
  client.peers = peers ?? undefined;
  const names: string[] = [];
  const logs: string[] = [];
  const link = createServerLink({
    name: "bantou-center-0123456789",
    log: (m) => logs.push(m),
    clientFactory: (n) => {
      names.push(n);
      client.name = n;
      return client;
    },
  });
  return { link, client, names, logs };
}

const META = { protocol: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version };

test("connect: center の名前で client を作る。登録に失敗（同名など）したら投げ、client を閉じる", async () => {
  const a = setup();
  await a.link.connect();
  assert.deepEqual(a.names, ["bantou-center-0123456789"]);
  assert.equal(a.link.name, "bantou-center-0123456789");
  await a.link.close();

  const b = setup();
  b.client.failConnect = true;
  await assert.rejects(() => b.link.connect(), /name already taken/);
  assert.equal(b.client.closed, true);
  // 接続できていないので送れない
  await assert.rejects(() => b.link.stop("srv", "pm1-cap"), /接続していない/);
});

test("connectKeeping: broker に届かない時は投げず、間隔を置いて繋ぎ直す。繋がったら止める", async () => {
  const client = new FakeClient();
  let calls = 0;
  client.connect = async () => {
    calls += 1;
    if (calls < 3) throw new Error("Remote broker at http://192.168.1.203:7901 is not reachable.");
  };
  const logs: string[] = [];
  const link = createServerLink({ name: "bantou-center-0123456789", log: (m) => logs.push(m), clientFactory: () => client, retryMs: 10 });
  await link.connectKeeping();
  assert.equal(calls, 1);
  // 繋がるまで送れない
  await assert.rejects(() => link.stop("srv", "pm1-cap"), /接続していない/);
  // 繋ぎ直しが 3 回目（成功）に届くまで待つ。固定の 100ms だと、並べて流して重い時に 2 回で止まって見える
  await waitUntil("繋ぎ直しが 3 回目に届く", () => calls >= 3, { state: () => ({ calls }) });
  assert.equal(calls, 3);
  assert.ok(logs.some((l) => l.includes("繋ぎ直す")));
  await link.stop("srv", "pm1-cap");
  assert.equal(client.sent.length, 1);
  await link.close();
});

test("connectKeeping: 同じ名前の error は投げる（起動しない）。繋ぎ直さない", async () => {
  const { link, client } = setup();
  client.failConnect = true;
  await assert.rejects(() => link.connectKeeping(), /name already taken/);
  assert.equal(isNameConflict(new Error("name already taken")), true);
  assert.equal(isNameConflict(new Error("Remote broker at http://h:7901 is not reachable.")), false);
});

test("connectKeeping: close で繋ぎ直しを止める", async () => {
  const client = new FakeClient();
  let calls = 0;
  client.connect = async () => {
    calls += 1;
    throw new Error("not reachable");
  };
  const link = createServerLink({ name: "bantou-center-0123456789", log: () => {}, clientFactory: () => client, retryMs: 10 });
  await link.connectKeeping();
  await link.close();
  const n = calls;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, n);
});

test("brokerOptions: brokerUrl があればそれだけを broker にして discovery を切り、env の host に従わない。無ければ空", () => {
  assert.deepEqual(brokerOptions(undefined), {});
  const o = brokerOptions("http://192.168.1.203:7901", { AGENT_MESSENGER_HOST: "10.0.0.9" });
  assert.deepEqual(o.brokers, ["http://192.168.1.203:7901"]);
  assert.equal(o.config?.host, "192.168.1.203");
  assert.equal(o.config?.discoveryEnabled, false);
});

test("brokerOptions: client の config の host・port を brokerUrl から作る（env の port・別 host に付け替えない。決め D133）", () => {
  const env = { AGENT_MESSENGER_PORT: "9999", AGENT_MESSENGER_HOST: "10.0.0.9" };
  const a = brokerOptions("http://127.0.0.1:7910", env);
  assert.equal(a.config?.host, "127.0.0.1");
  assert.equal(a.config?.port, 7910);
  const b = brokerOptions("http://192.168.1.203:7901", env);
  assert.equal(b.config?.host, "192.168.1.203");
  assert.equal(b.config?.port, 7901);
  assert.equal(b.config?.discoveryEnabled, false);
  // 既定の port（7901）の brokerUrl も今までどおり
  const c = brokerOptions("http://127.0.0.1:7901", {});
  assert.equal(c.config?.host, "127.0.0.1");
  assert.equal(c.config?.port, 7901);
  assert.deepEqual(c.brokers, ["http://127.0.0.1:7901"]);
});

test("launch: schema があれば本文に入る（guard を通る）。無ければ schema を入れない", async () => {
  const { link, client } = setup();
  await link.connect();
  const schema = { type: "http" as const, url: "http://h:7910/mcp/schemas", headers: { Authorization: "Bearer x" } };
  await link.launch("srv", { parentId: "pm1-cap", prompt: "p", ws: "ws://h/ws/worker", schema });
  await link.launch("srv", { parentId: "pm1-cap", prompt: "p", ws: "ws://h/ws/worker" });
  const a: unknown = JSON.parse(client.sent[0]!.text);
  const b = JSON.parse(client.sent[1]!.text) as Record<string, unknown>;
  assert.deepEqual((a as { schema: unknown }).schema, schema);
  assert.ok(isLaunchMessage(a));
  assert.equal("schema" in b, false);
  await link.close();
});

test("launch（protocol 2.3.0）: workerArgs があれば本文に文字の配列のまま入る（guard を通る）。無ければ workerArgs を入れない", async () => {
  const { link, client } = setup();
  await link.connect();
  const workerArgs = ["--settings", "{\"a\":1}", ""];
  await link.launch("srv", { parentId: "pm1-cap", prompt: "p", ws: "ws://h/ws/worker", workerArgs });
  await link.launch("srv", { parentId: "pm1-cap", prompt: "p", ws: "ws://h/ws/worker" });
  const a: unknown = JSON.parse(client.sent[0]!.text);
  const b = JSON.parse(client.sent[1]!.text) as Record<string, unknown>;
  assert.ok(isLaunchMessage(a));
  assert.deepEqual((a as { workerArgs: unknown }).workerArgs, workerArgs);
  assert.equal("workerArgs" in b, false);
  await link.close();
});

test("launch: 宛先は server の名前そのまま。本文は 1 つの JSON（invoke / launch）で、meta = bantou protocol", async () => {
  const { link, client } = setup();
  await link.connect();
  await link.launch("bantou-server-aaaaaaaaaa", { parentId: "pm1-cap", model: "sonnet", prompt: "do it", ws: "ws://h:7910/ws/worker?token=t" });
  assert.equal(client.sent.length, 1);
  const m = client.sent[0]!;
  assert.equal(m.to, "bantou-server-aaaaaaaaaa");
  assert.equal(m.delivery, "pull");
  assert.deepEqual(m.meta, META);
  const body: unknown = JSON.parse(m.text);
  assert.deepEqual(body, { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "pm1-cap", model: "sonnet", prompt: "do it", ws: "ws://h:7910/ws/worker?token=t" });
  assert.ok(isLaunchMessage(body));
  assert.ok(isServerMessage(body));
  await link.close();
});

test("2.1.0: launch に center を載せる（ws は載せたまま）。center-info は status / center-info で、meta の版は今の版", async () => {
  const { link, client } = setup();
  await link.connect();
  const center = { hosts: ["192.168.1.200", "fd00::5"], port: 7910, token: "derived" };
  await link.launch("srv", { parentId: "pm1-cap", prompt: "do it", ws: "ws://192.168.1.200:7910/ws/worker?token=derived", center });
  await link.sendCenterInfo("srv", center);
  const [launch, info] = client.sent.map((x) => ({ ...x, body: JSON.parse(x.text) as Record<string, unknown> }));
  assert.deepEqual(launch!.body, { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "pm1-cap", prompt: "do it", ws: "ws://192.168.1.200:7910/ws/worker?token=derived", center });
  assert.ok(isLaunchMessage(launch!.body));
  assert.deepEqual(info!.body, { protocol: "bantou", callType: "status", order: "center-info", center });
  assert.ok(isServerMessage(info!.body));
  assert.equal(info!.to, "srv");
  assert.deepEqual(info!.meta, { protocol: "bantou", version: MESSENGER_PROTOCOL.version });
  assert.deepEqual(launch!.meta, { protocol: "bantou", version: MESSENGER_PROTOCOL.version });
  await link.close();
});

test("2.1.0: server からの center-info の聞き直し（center 無し）で、置いた関数を送り主の名前で呼ぶ。警告行が付いても読める。server-info の答え・他の message では呼ばない", async () => {
  const { link, client } = setup();
  const asked: string[] = [];
  link.onCenterInfoRequest((from) => void asked.push(from));
  await link.connect();
  const ask = JSON.stringify({ protocol: "bantou", callType: "status", order: "center-info" });
  client.inbound({ text: ask });
  client.inbound({ from_name: "bantou-server-bbbbbbbbbb", text: `[agent-messenger warning] protocol bantou version mismatch\n${ask}` });
  client.inbound({ text: JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version: "0.7.0" }) });
  client.inbound({ text: JSON.stringify({ protocol: "bantou", callType: "status", order: "center-info", center: { hosts: ["a"], port: 1, token: "t" } }) });
  client.inbound({ text: "hello" });
  client.inbound({ text: ask, mode: "ping" });
  assert.deepEqual(asked, ["bantou-server-aaaaaaaaaa", "bantou-server-bbbbbbbbbb"]);
  assert.equal(link.serverVersionOf("bantou-server-aaaaaaaaaa"), "0.7.0");
  await link.close();
});

test("stop / reply（answer・approve・reject）/ server-info: protocol の guard を通る本文で送る", async () => {
  const { link, client } = setup();
  await link.connect();
  await link.stop("srv", "pm1-cap");
  await link.reply("srv", { sessionId: "s-1", order: "answer", content: "yes" });
  await link.reply("srv", { sessionId: "s-2", order: "approve" });
  await link.reply("srv", { sessionId: "s-3", order: "reject", content: "ignored" });
  await link.requestServerInfo("srv");
  const bodies = client.sent.map((s) => JSON.parse(s.text) as unknown);
  assert.deepEqual(bodies, [
    { protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "pm1-cap" },
    { protocol: "bantou", callType: "reply", order: "answer", "session-id": "s-1", content: "yes" },
    { protocol: "bantou", callType: "reply", order: "approve", "session-id": "s-2" },
    { protocol: "bantou", callType: "reply", order: "reject", "session-id": "s-3" },
    { protocol: "bantou", callType: "status", order: "server-info" },
  ]);
  for (const b of bodies) assert.ok(isServerMessage(b));
  for (const s of client.sent) assert.deepEqual(s.meta, META);
  await link.close();
});

test("送信失敗は投げる（呼び出し側が isError にする）", async () => {
  const { link, client } = setup();
  await link.connect();
  client.failSend = true;
  await assert.rejects(() => link.launch("srv", { parentId: "pm1-cap", model: "sonnet", prompt: "x", ws: "ws://h/ws/worker" }), /send failed/);
  await link.close();
});

test("server-info の答え: 送ってきた名前ごとに版を控える。他の message・不正な答えは控えない。警告行が付いても読める", async () => {
  const { link, client } = setup();
  await link.connect();
  assert.equal(link.serverVersionOf("bantou-server-aaaaaaaaaa"), undefined);
  client.inbound({ text: JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version: "1.2.3" }) });
  assert.equal(link.serverVersionOf("bantou-server-aaaaaaaaaa"), "1.2.3");
  client.inbound({ from_name: "bantou-server-bbbbbbbbbb", text: `[agent-messenger warning] version mismatch\n${JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version: "2.0.0" })}` });
  assert.equal(link.serverVersionOf("bantou-server-bbbbbbbbbb"), "2.0.0");
  client.inbound({ from_name: "x", text: "hello" });
  client.inbound({ from_name: "y", text: JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version: "v1" }) });
  client.inbound({ from_name: "z", mode: "ping", text: JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version: "9.9.9" }) });
  assert.equal(link.serverVersionOf("x"), undefined);
  assert.equal(link.serverVersionOf("y"), undefined);
  assert.equal(link.serverVersionOf("z"), undefined);
  await link.close();
});

test("stripWarning: 先頭の警告行だけ除く", () => {
  assert.equal(stripWarning("[agent-messenger warning] a\n[agent-messenger warning] b\n{}"), "{}");
  assert.equal(stripWarning("{}"), "{}");
});

test("listServers: protocol「bantou」で絞って列挙し、自分を除いて { name, host, protocol, last_seen } だけ返す。未接続・列挙に非対応は投げる", async () => {
  const { link, client } = setup([
    { id: "s-1", name: "srv-a", hostname: "host-a", last_seen: "2026-11-23T00:00:00.000Z", summary: "x", protocols: [{ name: "other", version: "9.9.9" }, { name: "bantou", version: "2.0.0" }] },
    { id: "s-2", name: "srv-b", protocols: [] },
    { id: "center-1", name: "bantou-center-0123456789", protocols: [{ name: "bantou", version: "2.0.0" }] },
  ]);
  await assert.rejects(link.listServers(), /接続していない/);
  await link.connect();
  assert.deepEqual(await link.listServers(), [
    { name: "srv-a", host: "host-a", protocol: "2.0.0", last_seen: "2026-11-23T00:00:00.000Z" },
    { name: "srv-b", host: null, protocol: null, last_seen: null },
  ]);
  assert.deepEqual(client.listCalls, [{ scope: "all", filter: { protocol: "bantou" } }]);
  client.peers = undefined;
  await assert.rejects(link.listServers(), /BROKER_UNSUPPORTED/);
  await link.close();
});

test("notifyPeer: 名前が一致する peer（自分以外）へ pull で送る（push は使わない）。絞り込みは無し", async () => {
  const { link, client } = setup([{ id: "peer-1", name: "pm1-cap" }, { id: "center-1", name: "pm1-cap" }, { id: "sess-1", name: "pm1-cap" }]);
  await link.connect();
  const r = await link.notifyPeer("pm1-cap", "hello");
  assert.deepEqual(r, { ok: true, to: "peer-1" });
  assert.deepEqual(client.sent, [{ to: "peer-1", text: "hello", delivery: "pull" }]);
  assert.deepEqual(client.listCalls, [{ scope: "all", filter: undefined }]);
  await link.close();
});

test("notifyPeer: 同名 peer が複数なら最後に登録したものへ送る", async () => {
  const { link, client, logs } = setup([
    { id: "new-1", name: "pm1-cap", registered_at: "2026-11-03T05:00:30.000Z" },
    { id: "old-1", name: "pm1-cap", registered_at: "2026-11-03T05:00:00.000Z" },
    { id: "none-1", name: "pm1-cap" },
  ]);
  await link.connect();
  assert.deepEqual(await link.notifyPeer("pm1-cap", "hello"), { ok: true, to: "new-1" });
  assert.deepEqual(client.sent, [{ to: "new-1", text: "hello", delivery: "pull" }]);
  assert.ok(logs.some((l) => l.includes("通知先の peer が複数")));
  await link.close();
});

test("notifyPeer: peer がいない・列挙できない・送信失敗・未接続は ok:false で理由を返す（投げない）", async () => {
  const a = setup([]);
  await a.link.connect();
  const r1 = await a.link.notifyPeer("pm1-cap", "x");
  assert.equal(r1.ok, false);
  assert.match((r1 as { reason: string }).reason, /peer pm1-cap がいない/);

  const b = setup(null);
  await b.link.connect();
  const r2 = await b.link.notifyPeer("pm1-cap", "x");
  assert.equal(r2.ok, false);
  assert.match((r2 as { reason: string }).reason, /送信失敗|BROKER_UNSUPPORTED/);

  const c = setup([{ id: "sess-1", name: "pm1-cap" }]);
  await c.link.connect();
  c.client.failSend = true;
  const r3 = await c.link.notifyPeer("pm1-cap", "x");
  assert.equal(r3.ok, false);
  assert.match((r3 as { reason: string }).reason, /送信失敗: send failed/);

  const d = setup();
  const r4 = await d.link.notifyPeer("pm1-cap", "x");
  assert.equal(r4.ok, false);
  assert.match((r4 as { reason: string }).reason, /接続できない/);
});

test("notifyPeer: 印（mark）の exclude の id と、印の since より古い登録は宛先から外す", async () => {
  const { link } = setup([
    { id: "old-1", name: "pm1-cap", registered_at: "2026-11-03T05:00:00.000Z" },
    { id: "old-2", name: "pm1-cap", registered_at: "2026-11-03T05:00:10.000Z" },
  ]);
  await link.connect();
  const mark = { exclude: new Set(["old-1"]), since: "2026-11-03T05:00:10.000Z" };
  assert.deepEqual(await link.notifyPeer("pm1-cap", "x", { mark }), { ok: true, to: "old-2" });
  const stale = await link.notifyPeer("pm1-cap", "x", { mark: { exclude: new Set(["old-1"]), since: "2026-11-03T05:01:00.000Z" } });
  assert.equal(stale.ok, false);
  await link.close();
});

test("peerMarkOf: since は全 peer の最新の登録時刻、同名 peer の id が exclude に入る。列挙できなければ null", async () => {
  const { link } = setup([
    { id: "a", name: "pm1-cap", registered_at: "2026-11-03T05:00:00.000Z" },
    { id: "b", name: "other", registered_at: "2026-11-03T05:00:40.000Z" },
    { id: "center-1", name: "pm1-cap", registered_at: "2026-11-03T05:09:00.000Z" },
  ]);
  await link.connect();
  const m = await link.peerMarkOf("pm1-cap");
  assert.deepEqual([...(m?.exclude ?? [])], ["a"]);
  assert.equal(m?.since, "2026-11-03T05:00:40.000Z");
  await link.close();

  const n = setup(null);
  await n.link.connect();
  assert.equal(await n.link.peerMarkOf("pm1-cap"), null);
});

test("hasPeer: 同名の peer（自分は除く）が在れば true、無ければ false、列挙できなければ null", async () => {
  const { link } = setup([
    { id: "a", name: "pm1-cap" },
    { id: "center-1", name: "pm2-cap" },
  ]);
  await link.connect();
  assert.equal(await link.hasPeer("pm1-cap"), true);
  assert.equal(await link.hasPeer("pm2-cap"), false, "自分（center の peer）は数えない");
  assert.equal(await link.hasPeer("pm3-cap"), false);
  await link.close();

  const n = setup(null);
  await n.link.connect();
  assert.equal(await n.link.hasPeer("pm1-cap"), null);
});

test("close 後の送信は投げる", async () => {
  const { link } = setup();
  await link.connect();
  await link.close();
  await assert.rejects(() => link.stop("srv", "pm1-cap"), /center 終了/);
});

// ---- protocol 2.4.0: 同時実行数（max-parallel） ----

const MP = { setting: null, default: 6, effective: 6 };
const peer = (name: string, id = `id-${name}`): LinkPeer => ({ id, name, protocols: [{ name: "bantou", version: "2.4.0" }] });
const infoReply = (version: string, maxParallel?: unknown): string => JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version, ...(maxParallel !== undefined ? { maxParallel } : {}) });
const mpReply = (requestId: string, maxParallel: unknown, error?: string): string =>
  JSON.stringify({ protocol: "bantou", callType: "invoke", order: "max-parallel", requestId, ...(error === undefined ? { ok: true } : { ok: false, error }), maxParallel });
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const sentBody = (client: FakeClient, i = -1): Record<string, unknown> => JSON.parse(client.sent.at(i)!.text) as Record<string, unknown>;
const orderOf = (client: FakeClient): string[] => client.sent.map((x) => String((JSON.parse(x.text) as { order: string }).order));

test("2.4.0 読む口: 対応の server は maxParallel、古い server は supported:false、控えだけの server は connected:false", async () => {
  const { link, client } = setup([peer("new"), peer("old")]);
  await link.connect();
  client.inbound({ from_name: "gone", text: infoReply("0.1.80", { setting: 3, default: 6, effective: 3 }) });
  const p = link.listMaxParallel(1000);
  await tick();
  const asked = client.sent.map((s) => [s.to, (JSON.parse(s.text) as { order: string }).order]);
  assert.deepEqual(asked.sort(), [["id-new", "server-info"], ["id-old", "server-info"]]);
  client.inbound({ from_name: "new", text: infoReply("0.1.88", MP) });
  client.inbound({ from_name: "old", text: infoReply("0.1.87") });
  const list = await p;
  assert.equal(list.brokerError, null);
  assert.deepEqual(list.servers, [
    { name: "gone", connected: false, supported: true, version: "0.1.80", maxParallel: { setting: 3, default: 6, effective: 3 } },
    { name: "new", connected: true, supported: true, version: "0.1.88", maxParallel: MP },
    { name: "old", connected: true, supported: false, version: "0.1.87", maxParallel: null },
  ]);
  await link.close();
});

test("2.4.0 読む口: 毎回 server-info を取り直す（並べて）。答えが無ければ控えを使う", async () => {
  const { link, client } = setup([peer("a"), peer("b")]);
  await link.connect();
  client.inbound({ from_name: "a", text: infoReply("0.1.88", MP) });
  client.inbound({ from_name: "b", text: infoReply("0.1.88", MP) });
  const p = link.listMaxParallel(200);
  await tick();
  // 控えが在っても 2 つとも聞く（1 つ目の答えを待たずに 2 つ目も送っている）
  assert.deepEqual(orderOf(client), ["server-info", "server-info"]);
  const changed = { setting: 9, default: 6, effective: 9 };
  client.inbound({ from_name: "a", text: infoReply("0.1.88", changed) });
  // b は答えない → 控え
  const rows = (await p).servers;
  assert.deepEqual(rows.map((r) => [r.name, r.maxParallel]), [["a", changed], ["b", MP]]);
  await link.listMaxParallel(20);
  assert.equal(client.sent.length, 4, "2 度目も聞き直す");
  await link.close();
});

test("2.4.0 読む口: 答えない server は時間切れで supported:false・maxParallel null", async () => {
  const { link } = setup([peer("mute")]);
  await link.connect();
  assert.deepEqual(await link.listMaxParallel(20), { brokerError: null, servers: [{ name: "mute", connected: true, supported: false, version: null, maxParallel: null }] });
  await link.close();
});

test("2.4.0 読む口: broker に聞けない時は投げず、控えを connected:false で返し一覧の brokerError に訳", async () => {
  const { link, client } = setup(null);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  assert.deepEqual(await link.listMaxParallel(20), { brokerError: "broker に聞けない: BROKER_UNSUPPORTED", servers: [{ name: "srv", connected: false, supported: true, version: "0.1.88", maxParallel: MP }] });
  await link.close();
});

test("2.4.0 読む口: broker に聞けず控えも無い時も brokerError を返す（servers は空）", async () => {
  const { link } = setup(null);
  await link.connect();
  assert.deepEqual(await link.listMaxParallel(20), { brokerError: "broker に聞けない: BROKER_UNSUPPORTED", servers: [] });
  await link.close();
});

test("2.4.0 server-info: maxParallel の形が壊れていれば supported:false・maxParallel null", async () => {
  const { link, client } = setup([]);
  await link.connect();
  for (const [i, bad] of [{ setting: "4", default: 6, effective: 4 }, { setting: null, default: 6 }, 7, null].entries()) {
    client.inbound({ from_name: `bad${i}`, text: infoReply("0.1.88", bad) });
  }
  const rows = (await link.listMaxParallel(20)).servers;
  assert.equal(rows.length, 4);
  for (const r of rows) {
    assert.equal(r.supported, false);
    assert.equal(r.maxParallel, null);
    assert.equal(r.version, "0.1.88");
  }
  assert.equal(link.serverInfoOf("bad0")?.maxParallel, undefined);
  await link.close();
});

test("2.4.0 変える口: 成功は答えの値を返し、server-info の控えが新しい値になる。requestId を付け、meta は今の版", async () => {
  const { link, client } = setup([peer("srv")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  const p = link.setMaxParallel("srv", 10);
  await tick();
  const sent = client.sent.at(-1)!;
  const body = sentBody(client);
  assert.equal(typeof body.requestId, "string");
  assert.ok((body.requestId as string).length > 0);
  assert.deepEqual(body, { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: body.requestId, maxParallel: 10 });
  assert.deepEqual(sent.meta, { protocol: "bantou", version: MESSENGER_PROTOCOL.version });
  const next = { setting: 10, default: 6, effective: 10 };
  client.inbound({ from_name: "srv", text: mpReply(String(body.requestId), next) });
  assert.deepEqual(await p, { server: "srv", ok: true, maxParallel: next });
  assert.deepEqual(link.serverInfoOf("srv")?.maxParallel, next);
  const q = link.setMaxParallel("srv", null);
  await tick();
  const b2 = sentBody(client);
  assert.equal(b2.maxParallel, null);
  assert.notEqual(b2.requestId, body.requestId, "要求ごとに別の requestId");
  client.inbound({ from_name: "srv", text: mpReply(String(b2.requestId), MP) });
  assert.equal((await q).ok, true);
  await link.close();
});

test("2.4.0 変える口: 2 つ同時に変えても、各々が自分の requestId の答えを受ける", async () => {
  const { link, client } = setup([peer("srv")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  const p1 = link.setMaxParallel("srv", 3);
  const p2 = link.setMaxParallel("srv", 4);
  await tick();
  const bodies = client.sent.map((x) => JSON.parse(x.text) as { requestId: string; maxParallel: number });
  const id3 = bodies.find((b) => b.maxParallel === 3)!.requestId;
  const id4 = bodies.find((b) => b.maxParallel === 4)!.requestId;
  // 逆の順で答える
  client.inbound({ from_name: "srv", text: mpReply(id4, { setting: 4, default: 6, effective: 4 }) });
  client.inbound({ from_name: "srv", text: mpReply(id3, { setting: 3, default: 6, effective: 3 }) });
  assert.equal((await p1).maxParallel.setting, 3);
  assert.equal((await p2).maxParallel.setting, 4);
  await link.close();
});

test("2.4.0 変える口: 時間切れの後に遅れて来た答えは次の要求の答えにならない（控えはその値に合わせる）", async () => {
  const { link, client } = setup([peer("srv")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  await assert.rejects(link.setMaxParallel("srv", 4, 30), /時間切れ/);
  const lateId = String(sentBody(client).requestId);
  const p = link.setMaxParallel("srv", 7, 200);
  await tick();
  const late = { setting: 4, default: 6, effective: 4 };
  client.inbound({ from_name: "srv", text: mpReply(lateId, late) });
  assert.deepEqual(link.serverInfoOf("srv")?.maxParallel, late, "控えは遅れた答えの値に合わせる");
  // 合わない requestId の答えも受けない
  client.inbound({ from_name: "srv", text: mpReply("other", late) });
  // 別の server からの同じ requestId の答えも受けない
  const curId = String(sentBody(client).requestId);
  client.inbound({ from_name: "intruder", text: mpReply(curId, late) });
  await tick();
  const seven = { setting: 7, default: 6, effective: 7 };
  client.inbound({ from_name: "srv", text: mpReply(curId, seven) });
  assert.deepEqual(await p, { server: "srv", ok: true, maxParallel: seven });
  await link.close();
});

test("2.4.0 変える口: server の ok:false はそのまま返す", async () => {
  const { link, client } = setup([peer("srv")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  const p = link.setMaxParallel("srv", 8);
  await tick();
  client.inbound({ from_name: "srv", text: mpReply(String(sentBody(client).requestId), MP, "config.json を書けない") });
  assert.deepEqual(await p, { server: "srv", ok: false, error: "config.json を書けない", maxParallel: MP });
  await link.close();
});

test("2.4.0 変える口: 範囲外・古い server・つながっていない server には送らずに error（古い server は server-info を取り直してから）", async () => {
  const { link, client } = setup([peer("srv"), peer("old")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  client.inbound({ from_name: "old", text: infoReply("0.1.87") });
  for (const v of [0, 33, 2.5, -1]) await assert.rejects(link.setMaxParallel("srv", v), /1〜32 の整数/);
  await assert.rejects(link.setMaxParallel("old", 4, 30), /対応していない/);
  await assert.rejects(link.setMaxParallel("nowhere", 4), /つながっていない/);
  assert.deepEqual(orderOf(client), ["server-info"], "max-parallel は送らない（古い server には server-info だけ聞き直す）");
  await link.close();
});

test("2.4.0 変える口: 古い控えの後に上がり直した server は、server-info を取り直して送れる", async () => {
  const { link, client } = setup([peer("srv")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.87") });
  const p = link.setMaxParallel("srv", 5, 1000);
  await tick();
  assert.deepEqual(orderOf(client), ["server-info"]);
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  await tick();
  assert.deepEqual(orderOf(client), ["server-info", "max-parallel"]);
  const five = { setting: 5, default: 6, effective: 5 };
  client.inbound({ from_name: "srv", text: mpReply(String(sentBody(client).requestId), five) });
  assert.deepEqual(await p, { server: "srv", ok: true, maxParallel: five });
  await link.close();
});

test("2.4.0 変える口: broker に聞けない時は「broker に聞けない: <訳>」の error で、送らない", async () => {
  const { link, client } = setup(null);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  await assert.rejects(link.setMaxParallel("srv", 4), /broker に聞けない: BROKER_UNSUPPORTED/);
  assert.equal(client.sent.length, 0);
  await link.close();
});

test("2.4.0 変える口: 答えが来なければ時間切れの error", async () => {
  const { link, client } = setup([peer("srv")]);
  await link.connect();
  client.inbound({ from_name: "srv", text: infoReply("0.1.88", MP) });
  await assert.rejects(link.setMaxParallel("srv", 4, 30), /時間切れ/);
  assert.equal(client.sent.length, 1);
  await link.close();
});

// ---- protocol 2.5.0: 能力（workerCapabilities）。控えで済ませない ----

const CAPS25 = { launchSchemaVersion: 1, agents: [{ pluginId: "claude", models: [{ modelId: "opus", label: "Opus" }], defaultModelId: "opus" }] };
const infoWithCaps = (version: string, caps: unknown): string => JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version, workerCapabilities: caps });

test("2.5.0 freshServerInfo: 聞いた相手の id からの答えだけを返す。答えが無ければ訳つきの ok:false（控えを返さない。能力は控えない）", async () => {
  const { link, client } = setup([peer("s")]);
  await link.connect();
  client.inbound({ from_id: "id-s", from_name: "s", text: infoWithCaps("2.5.0", CAPS25) });
  assert.equal(link.serverInfoOf("s")?.workerCapabilities, undefined, "能力は控えない");
  assert.equal(link.serverInfoOf("s")?.version, "2.5.0", "版は控える");
  const silent = await link.freshServerInfo("s", 20);
  assert.ok(!silent.ok && /答えが .* 秒の内に無い/.test(silent.why), "時間切れ = 不達");
  const p = link.freshServerInfo("s", 1000);
  await tick();
  client.inbound({ from_id: "id-other", from_name: "s", text: infoWithCaps("9.9.9", CAPS25) });
  client.inbound({ from_name: "s", text: infoWithCaps("9.9.8", CAPS25) });
  client.inbound({ from_id: "id-s", from_name: "s", text: infoWithCaps("2.5.1", { ...CAPS25, agents: [] }) });
  const got = await p;
  assert.ok(got.ok);
  assert.deepEqual([got.peerId, got.info.version, got.info.workerCapabilities], ["id-s", "2.5.1", { ...CAPS25, agents: [] }]);
  await link.close();
});

test("2.5.0 freshServerInfo・peerOf: どの相手か決まらなければ、名前のまま送らずに本当の訳を返す（居ない・別の host に 2 つ・broker に聞けない・送れない）", async () => {
  const { link, client } = setup([]);
  await link.connect();
  const why = async (): Promise<string> => {
    const [a, b] = [await link.freshServerInfo("s", 20), await link.peerOf("s")];
    assert.ok(!a.ok && !b.ok);
    assert.equal(a.why, b.why);
    return a.why;
  };
  assert.match(await why(), /表に居ない/);
  client.peers = [{ ...peer("s", "a"), hostname: "h1" }, { ...peer("s", "b"), hostname: "h2" }];
  assert.match(await why(), /別の host に複数在る.*h1, h2/);
  client.peers = undefined;
  assert.match(await why(), /broker に聞けない: BROKER_UNSUPPORTED/);
  assert.equal(client.sent.length, 0);
  client.peers = [peer("s")];
  client.failSend = true;
  const r = await link.freshServerInfo("s", 20);
  assert.ok(!r.ok && /送れない: send failed/.test(r.why));
  assert.deepEqual(await link.peerOf("s"), { ok: true, peerId: "id-s" });
  await link.close();
});

test("launch: 相手の id を渡すと、名前から引き直さずにその id だけに送る。本文は id を渡さない時と同じ", async () => {
  const { link, client } = setup([peer("srv", "id-new")]);
  await link.connect();
  const input = { parentId: "pm1-cap", prompt: "p", ws: "ws://h/ws/worker" };
  await link.launch("srv", input, "id-checked");
  assert.deepEqual(client.listCalls, []);
  await link.launch("srv", input);
  assert.deepEqual(client.sent.map((s) => s.to), ["id-checked", "id-new"]);
  assert.equal(client.sent[0]!.text, client.sent[1]!.text);
  assert.deepEqual(client.sent[0]!.meta, client.sent[1]!.meta);
  await link.close();
});

test("2.5.0 listCapabilities: known / unsupported（能力なし）/ unknown（切れた・答えが無い）。切れた server の能力は出さない", async () => {
  const { link, client } = setup([peer("new"), peer("old"), peer("mute")]);
  await link.connect();
  client.inbound({ from_name: "gone", text: infoWithCaps("2.5.0", CAPS25) });
  const p = link.listCapabilities({ timeoutMs: 100 });
  await tick();
  client.inbound({ from_id: "id-new", from_name: "new", text: infoWithCaps("2.5.0", CAPS25) });
  client.inbound({ from_id: "id-old", from_name: "old", text: infoReply("2.4.0", MP) });
  const l = await p;
  assert.deepEqual(l.servers.map((s) => [s.name, s.connected, s.state, s.capabilities !== null]), [["gone", false, "unknown", false], ["mute", true, "unknown", false], ["new", true, "known", true], ["old", true, "unsupported", false]]);
  await link.close();
});

/** brokerOptions の結果を client の解決（resolveBroker）に通した時の URL。reach = health が通る URL（無ければ全部届かない）。 */
async function resolvedUrl(brokerUrl: string, reach: ((url: string) => boolean) | null, env: NodeJS.ProcessEnv = {}): Promise<string> {
  const o = brokerOptions(brokerUrl, env);
  const fake = { setUrl: () => {}, health: async (u: string) => reach?.(u) ?? false } as unknown as Parameters<typeof resolveBroker>[1];
  const r = await resolveBroker(o.config!, fake, () => {}, o.brokers);
  return r.url;
}

test("brokerOptions: https は scheme を落とさない（https://b.example:8443 → その URL）。決め D135", async () => {
  const env = { AGENT_MESSENGER_PORT: "9999" };
  assert.equal(await resolvedUrl("https://b.example:8443", (u) => u === "https://b.example:8443", env), "https://b.example:8443");
  assert.equal(await resolvedUrl("https://b.example:443", (u) => u === "https://b.example", env), "https://b.example"); // 書いた :443 は client の origin では省かれる（同じ URL）
  assert.equal(brokerOptions("https://b.example", env).config?.host, "");
});

test("brokerOptions: 届かない時の fallback の先は別の broker（7901・env の port・brokerUrl の port）へ向かない 1。決め D135", async () => {
  const env = { AGENT_MESSENGER_PORT: "9999" };
  assert.equal(await resolvedUrl("https://b.example:8443", null, env), "http://127.0.0.1:1");
  assert.equal(await resolvedUrl("https://b.example", null, env), "http://127.0.0.1:1");
  // brokerUrl の port が host の常設 broker と同じ 7901 でも、fallback は 7901 へ行かない
  assert.doesNotMatch(await resolvedUrl("https://b.example:7901", null, env), /:7901$/);
});

test("brokerOptions: path 付きは scheme・host・port を保つ（path は client が落とす。既知の限界）。決め D135", async () => {
  assert.equal(await resolvedUrl("http://h.example:7901/base/", (u) => u === "http://h.example:7901", {}), "http://h.example:7901");
  assert.equal(brokerOptions("http://h.example:7901/base/", {}).config?.host, "");
  assert.deepEqual(brokerOptions("http://h.example:7901/base/", {}).brokers, ["http://h.example:7901/base/"]);
});

test("brokerOptions: port なしの http は env の port、IPv6 は括弧つきで組む（host の形）", async () => {
  const a = brokerOptions("http://h.example", { AGENT_MESSENGER_PORT: "9999" });
  assert.equal(a.config?.host, "h.example");
  assert.equal(a.config?.port, 9999);
  assert.equal(await resolvedUrl("http://[::1]:7910", null, {}), "http://[::1]:7910");
  assert.equal(await resolvedUrl("http://[::1]:7910/", null, {}), "http://[::1]:7910");
});

test("brokerOptions: port の無い brokerUrl は env の AGENT_MESSENGER_PORT か 7901 を補う（直す前の client と同じ。決め D137）", async () => {
  // http（path なし）
  assert.equal(await resolvedUrl("http://192.168.1.5", (u) => u === "http://192.168.1.5:7901", {}), "http://192.168.1.5:7901");
  assert.equal(await resolvedUrl("http://192.168.1.5", (u) => u === "http://192.168.1.5:9999", { AGENT_MESSENGER_PORT: "9999" }), "http://192.168.1.5:9999");
  assert.equal(await resolvedUrl("http://192.168.1.5", null, {}), "http://192.168.1.5:7901");
  // https・path 付き
  assert.equal(await resolvedUrl("https://b.example", (u) => u === "https://b.example:7901", {}), "https://b.example:7901");
  assert.equal(await resolvedUrl("https://b.example", (u) => u === "https://b.example:9999", { AGENT_MESSENGER_PORT: "9999" }), "https://b.example:9999");
  assert.equal(await resolvedUrl("http://h.example/base/", (u) => u === "http://h.example:7901", {}), "http://h.example:7901");
  // 届かない時の fallback は別の broker（7901・env の port）へ向かない
  assert.equal(await resolvedUrl("https://b.example", null, {}), "http://127.0.0.1:1");
  assert.equal(await resolvedUrl("https://b.example", null, { AGENT_MESSENGER_PORT: "9999" }), "http://127.0.0.1:1");
  // 書いてある port は触らない（:80・:443 も）
  assert.equal(brokerOptions("http://h.example:80", {}).config?.port, 80);
  assert.deepEqual(brokerOptions("https://b.example:443", {}).brokers, ["https://b.example:443"]);
  assert.equal(await resolvedUrl("https://b.example:443", null, {}), "http://127.0.0.1:443"); // 書いた :443 を client が 1 に読み替えない
});

test("withDefaultPort: port なしだけ補う（IPv6・path・query・userinfo も）。client と post が同じ URL を使う", () => {
  assert.equal(withDefaultPort("http://h", {}), "http://h:7901");
  assert.equal(withDefaultPort("http://h/", { AGENT_MESSENGER_PORT: "9999" }), "http://h:9999/");
  assert.equal(withDefaultPort("https://h/base?x=1", {}), "https://h:7901/base?x=1");
  assert.equal(withDefaultPort("http://[::1]", {}), "http://[::1]:7901");
  assert.equal(withDefaultPort("http://[::1]:7910", {}), "http://[::1]:7910");
  assert.equal(withDefaultPort("http://u:p@h", {}), "http://u:p@h:7901");
  assert.equal(withDefaultPort("http://h:80", {}), "http://h:80");
  assert.equal(withDefaultPort("not a url", {}), "not a url");
  assert.deepEqual(brokerOptions("http://h", {}).brokers, [withDefaultPort("http://h", {})]);
});

test("catalog-query / catalog-state: 名前が指す peer の id と from_id が一致する時だけ受ける。同名の別 peer・id 無しは捨てる。受けた時は照合済みの peerId を渡す", async () => {
  const { link, client } = setup([peer("srv", "real-1")]);
  const got: Array<{ from: string; kind: string; peerId: string }> = [];
  link.onCatalogMessage((from, m, peerId) => void got.push({ from, kind: m.kind, peerId }));
  await link.connect();
  const q = JSON.stringify({ protocol: "bantou", callType: "status", order: "catalog-query", requestId: "r1" });
  const s = JSON.stringify({ protocol: "bantou", callType: "status", order: "catalog-state", catalogId: "c-1", revision: 1, plugins: [] });
  client.inbound({ from_name: "srv", from_id: "fake-9", text: q });
  client.inbound({ from_name: "srv", from_id: "fake-9", text: s });
  client.inbound({ from_name: "srv", text: q });
  client.inbound({ from_name: "srv", from_id: "real-1", text: q });
  client.inbound({ from_name: "srv", from_id: "real-1", text: s });
  await waitUntil("catalog 受信2件", () => got.length >= 2);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(got, [{ from: "srv", kind: "query", peerId: "real-1" }, { from: "srv", kind: "state", peerId: "real-1" }]);
  await link.close();
});

test("sendCatalog: peerId を渡すと名前から引き直さずその peer に送る", async () => {
  const { link, client } = setup([peer("srv", "other")]);
  await link.connect();
  await link.sendCatalog("srv", { protocol: "bantou", callType: "reply", order: "catalog-response", requestId: "r1" } as never, "asker-1");
  assert.deepEqual(client.sent.map((x) => x.to), ["asker-1"]);
  await link.close();
});
