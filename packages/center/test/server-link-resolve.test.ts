import assert from "node:assert/strict";
import { test } from "node:test";
import { MESSENGER_PROTOCOL } from "@agent-hand/bantou-protocol";
import { isPeerNotFound } from "../src/remotes.js";
import { createServerLink, isAmbiguous, type LinkClient, type LinkMeta, type LinkPeer } from "../src/server-link.js";

const SRV = "bantou-server-aaaaaaaaaa";

/** 偽の client。peers は一覧（生きている peer だけ）として返す。sendFail は送り先ごとの失敗を作る。 */
class FakeClient implements LinkClient {
  sent: Array<{ to: string; text: string; delivery?: string; meta?: LinkMeta }> = [];
  attempts: string[] = [];
  peers: LinkPeer[] | (() => LinkPeer[]) = [];
  listCalls: Array<{ scope?: string; filter?: unknown }> = [];
  sendFail: (to: string) => Error | undefined = () => undefined;
  peer = { id: "center-1" };
  async connect(): Promise<void> {}
  async close(): Promise<void> {}
  async send(to: string, text: string, delivery?: "pull" | "push", meta?: LinkMeta): Promise<unknown> {
    this.attempts.push(to);
    const err = this.sendFail(to);
    if (err) throw err;
    this.sent.push({ to, text, ...(delivery ? { delivery } : {}), ...(meta ? { meta } : {}) });
    return {};
  }
  async listPeers(scope?: "all" | "host" | "directory" | "repo", filter?: unknown): Promise<LinkPeer[]> {
    this.listCalls.push({ scope, filter });
    return typeof this.peers === "function" ? this.peers() : this.peers;
  }
  onMessage(): () => void {
    return () => {};
  }
}

async function setup(peers: LinkPeer[] | (() => LinkPeer[])) {
  const client = new FakeClient();
  client.peers = peers;
  const logs: string[] = [];
  const link = createServerLink({ name: "bantou-center-0123456789", log: (m) => logs.push(m), clientFactory: () => client });
  await link.connect();
  return { link, client, logs };
}

const peer = (id: string, host: string, registered_at?: string, last_seen?: string): LinkPeer => ({
  id,
  name: SRV,
  hostname: host,
  ...(registered_at ? { registered_at } : {}),
  ...(last_seen ? { last_seen } : {}),
});

/** launch・stop・reply を 1 回ずつ送る。 */
async function sendAll(link: Awaited<ReturnType<typeof setup>>["link"]): Promise<void> {
  await link.launch(SRV, { parentId: "pm1-cap", prompt: "p", ws: "w" });
  await link.stop(SRV, "pm1-cap");
  await link.reply(SRV, { sessionId: "s1", order: "approve" });
}

test("1 つ: その peer の id で送る。launch・stop・reply のどれもが protocol で絞らない一覧で解決する", async () => {
  const s = await setup([peer("p1", "h1"), { id: "other", name: "bantou-server-bbbbbbbbbb", hostname: "h1" }, { id: "center-1", name: SRV }]);
  await sendAll(s.link);
  assert.deepEqual(s.client.sent.map((m) => m.to), ["p1", "p1", "p1"]);
  assert.deepEqual(s.client.listCalls, Array(3).fill({ scope: "all", filter: undefined }));
  assert.deepEqual(s.client.sent[0].meta, { protocol: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version });
  assert.equal(s.client.sent[0].delivery, "pull");
  await s.link.close();
});

test("同じ host の複数: registered_at の一番新しい id で送り、選んだ事を log に残す", async () => {
  const s = await setup([peer("old", "h1", "2026-12-10T00:00:00.000Z"), peer("new", "h1", "2026-12-10T00:01:00.000Z"), peer("mid", "h1", "2026-12-10T00:00:30.000Z")]);
  await sendAll(s.link);
  assert.deepEqual(s.client.sent.map((m) => m.to), ["new", "new", "new"]);
  assert.ok(s.logs.some((l) => /送り先の peer が複数: name=bantou-server-aaaaaaaaaa .*-> new/.test(l)));
  await s.link.close();
});

test("同じ host の複数で registered_at が無い: last_seen の一番新しい id", async () => {
  const s = await setup([peer("a", "h1", undefined, "2026-12-10T00:02:00.000Z"), peer("b", "h1", undefined, "2026-12-10T00:01:00.000Z")]);
  await s.link.stop(SRV, "pm1-cap");
  assert.deepEqual(s.client.sent.map((m) => m.to), ["a"]);
  await s.link.close();
});

test("別の host の複数: 選ばずに、host の一覧を載せた error。送らない", async () => {
  const s = await setup([peer("a", "h1", "2026-12-10T00:00:00.000Z"), peer("b", "h2", "2026-12-10T00:01:00.000Z")]);
  for (const send of [() => s.link.launch(SRV, { parentId: "pm1-cap", prompt: "p", ws: "w" }), () => s.link.stop(SRV, "pm1-cap"), () => s.link.reply(SRV, { sessionId: "s1", order: "answer", content: "c" })]) {
    await assert.rejects(send, /同じ名前の server "bantou-server-aaaaaaaaaa" が別の host に複数在る.*host=h1, h2/);
  }
  assert.equal(s.client.attempts.length, 0);
  await s.link.close();
});

test("0 件: 名前のまま送る（not found の扱いは今のまま、broker の文がそのまま投げられる）", async () => {
  const s = await setup([]);
  await sendAll(s.link);
  assert.deepEqual(s.client.sent.map((m) => m.to), [SRV, SRV, SRV]);
  s.client.sendFail = (to) => new Error(`Failed to send: Peer "${to}" not found (no id or name matches)`);
  await assert.rejects(() => s.link.stop(SRV, "pm1-cap"), /Peer "bantou-server-aaaaaaaaaa" not found/);
  await s.link.close();
});

test("ambiguous の後: 解決をやり直して id で 1 回だけ送り直す", async () => {
  // 1 回目の一覧は 0 件（名前で送る）→ broker は ambiguous。2 回目の一覧で同じ host の 2 件が見え、新しい方へ送り直す
  let n = 0;
  const s = await setup(() => (n++ === 0 ? [] : [peer("old", "h1", "2026-12-10T00:00:00.000Z"), peer("new", "h1", "2026-12-10T00:01:00.000Z")]));
  s.client.sendFail = (to) => (to === SRV ? new Error(`Failed to send: Name "${SRV}" is ambiguous`) : undefined);
  await s.link.stop(SRV, "pm1-cap");
  assert.deepEqual(s.client.attempts, [SRV, "new"]);
  assert.deepEqual(s.client.sent.map((m) => m.to), ["new"]);
  assert.ok(s.logs.some((l) => /送り先の名前が重複/.test(l)));
  await s.link.close();
});

test("ambiguous の後の送り直しも失敗: 送り直しの error を返し（元の ambiguous は cause）、理由を log に残す。送り直しは 1 回だけ", async () => {
  let n = 0;
  const s = await setup(() => (n++ === 0 ? [] : [peer("p1", "h1")]));
  s.client.sendFail = (to) => (to === SRV ? new Error(`Failed to send: Name "${SRV}" is ambiguous`) : new Error("send failed"));
  await assert.rejects(
    () => s.link.reply(SRV, { sessionId: "s1", order: "reject" }),
    (e: unknown) => e instanceof Error && e.message === "send failed" && !isAmbiguous(e) && isAmbiguous(e.cause),
  );
  assert.deepEqual(s.client.attempts, [SRV, "p1"]);
  assert.ok(s.logs.some((l) => /送り直しの失敗: name=bantou-server-aaaaaaaaaa -> p1 send failed/.test(l)));
  await s.link.close();
});

test("ambiguous の後の送り直しが not found: not found の error を返す（呼び手の isPeerNotFound が効く）", async () => {
  let n = 0;
  const s = await setup(() => (n++ === 0 ? [] : [peer("p1", "h1")]));
  s.client.sendFail = (to) =>
    to === SRV ? new Error(`Failed to send: Name "${SRV}" is ambiguous`) : new Error(`Failed to send: Peer "${to}" not found (no id or name matches)`);
  await assert.rejects(
    () => s.link.stop(SRV, "pm1-cap"),
    (e: unknown) => e instanceof Error && isPeerNotFound(e) && isAmbiguous(e.cause),
  );
  assert.deepEqual(s.client.attempts, [SRV, "p1"]);
  await s.link.close();
});

test("protocol をまだ名乗っていない新しい登録と古い登録が並ぶ: 新しい方へ送る", async () => {
  // 起動の直後（connect の後・setProtocol の前）の新しい登録は protocols が空。protocol で絞らないので一覧に出て、新しい方が選ばれる
  const s = await setup([
    { ...peer("old", "h1", "2026-12-10T00:00:00.000Z"), protocols: [{ name: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version }] },
    { ...peer("new", "h1", "2026-12-10T00:01:00.000Z"), protocols: [] },
  ]);
  await sendAll(s.link);
  assert.deepEqual(s.client.sent.map((m) => m.to), ["new", "new", "new"]);
  await s.link.close();
});

test("ambiguous の後に解決が 0 件: 送り直さず元の error を返す", async () => {
  const s = await setup([]);
  s.client.sendFail = () => new Error(`Failed to send: Name "${SRV}" is ambiguous`);
  await assert.rejects(() => s.link.launch(SRV, { parentId: "pm1-cap", prompt: "p", ws: "w" }), /is ambiguous/);
  assert.deepEqual(s.client.attempts, [SRV]);
  await s.link.close();
});
