import assert from "node:assert/strict";
import { test } from "node:test";
import { createRemoteManager, isPeerNotFound, type RemoteRecord } from "../src/remotes.js";
import type { ServerLink, ServerListEntry } from "../src/server-link.js";
import { createWorkerTracker } from "../src/worker-ws.js";

/** agent-messenger の broker が、居ない宛先に返す文（client が `Failed to send: ` を前に付ける）。 */
const notFound = (to: string): string => `Failed to send: Peer "${to}" not found (no id or name matches)`;

const OLD = "bantou-server-aaaaaaaaaa";
const NEW = "bantou-server-bbbbbbbbbb";

/** registered に在る名前へは届く。無い名前へは broker の「not found」で失敗する。down を立てると、どの宛先も別の失敗になる。 */
function setup(o: { registered: ServerListEntry[]; initial?: RemoteRecord[]; servers?: string[]; listFails?: boolean }) {
  const sent: Array<{ op: string; server: string }> = [];
  let down: string | undefined;
  const deliver = (op: string) => async (server: string): Promise<void> => {
    if (down !== undefined) throw new Error(down);
    if (!o.registered.some((s) => s.name === server)) throw new Error(notFound(server));
    sent.push({ op, server });
  };
  const link = {
    name: "bantou-center-0123456789",
    launch: deliver("launch"),
    stop: deliver("stop"),
    reply: deliver("reply"),
    // protocol 2.1.0（center-info）の link でも同じ偽物で動くように置く（この test では使わない）
    sendCenterInfo: async () => {},
    onCenterInfoRequest: () => {},
    listServers: async () => {
      if (o.listFails) throw new Error("messenger に接続していない");
      return o.registered;
    },
  } as unknown as ServerLink;
  let saved: RemoteRecord[] = o.initial ?? [];
  const tracker = createWorkerTracker({ now: () => 1_000_000, silentMs: 60_000 });
  const manager = createRemoteManager({
    link,
    store: { load: async () => structuredClone(saved), save: async (items: RemoteRecord[]) => void (saved = structuredClone(items)) },
    log: () => {},
    tracker,
    wsUrl: () => "ws://10.0.0.5:7910/ws/worker?token=tok",
    ...(o.servers ? { serversOf: () => o.servers } : {}),
    now: () => 1_000_000,
    summaryCheckMs: 0,
  });
  return { manager, sent, tracker, saved: () => saved, downWith: (m: string | undefined) => void (down = m) };
}

const rec = (server: string): RemoteRecord => ({ remote_id: `pm1-cap@${server}`, session: "pm1", server, serverName: server, createdAt: "2026-12-01T00:00:00.000Z" });
const entry = (name: string, host: string | null): ServerListEntry => ({ name, host, protocol: "2.0.0", last_seen: null });

test("isPeerNotFound: broker の「宛先が居ない」の文だけを当てる", () => {
  assert.equal(isPeerNotFound(new Error(notFound(OLD))), true);
  assert.equal(isPeerNotFound(notFound("proA1989")), true);
  assert.equal(isPeerNotFound(new Error("send failed")), false);
  assert.equal(isPeerNotFound(new Error("messenger に接続していない")), false);
  assert.equal(isPeerNotFound(new Error("Remote broker at http://10.0.0.1:7899 is not reachable")), false);
  assert.equal(isPeerNotFound(new Error("Protocol bantou@9 not found (registered versions: 2.0.0)")), false);
});

test("stop: server の名前が居ない（名前が変わった）時は、stop を送れなくても控えを消す。sent: false と、今の server の名前と host を返す", async () => {
  const s = setup({ registered: [entry(NEW, "proA1989")], initial: [rec(OLD)] });
  await s.manager.restore();
  s.tracker.note("pm1-cap");
  const r = await s.manager.stop({ owner: "pm1", server: OLD });
  assert.equal(r.sent, false);
  assert.equal(r.forgotten, true);
  assert.equal(r.remote_id, `pm1-cap@${OLD}`);
  assert.match(r.note ?? "", new RegExp(`${NEW}（host=proA1989）`));
  assert.deepEqual(s.sent, []);
  assert.deepEqual(s.manager.list(), []);
  assert.deepEqual(s.saved(), []);
  assert.equal(s.tracker.lastAt("pm1-cap"), undefined);
  // 控えが消えたので、session の名前の再利用も通る
  assert.equal(s.manager.conflictsWith("pm1", "rename", "other"), null);
});

test("stop: 居ない名前で控えも無ければ、案内つきの error（何も消さない）", async () => {
  const s = setup({ registered: [entry(NEW, "proA1989")], initial: [rec(NEW)] });
  await s.manager.restore();
  await assert.rejects(() => s.manager.stop({ owner: "pm1", server: "proA1989" }), (e: Error) => {
    assert.match(e.message, /server「proA1989」が agent-messenger に居ない/);
    assert.match(e.message, new RegExp(`${NEW}（host=proA1989）`));
    assert.match(String((e.cause as Error).message), /not found/);
    return true;
  });
  assert.equal(s.manager.list().length, 1);
});

test("stop: 宛先が居ない以外の失敗（broker に届かない等）は、今までどおり投げて控えを残す", async () => {
  const s = setup({ registered: [], initial: [rec(OLD)] });
  await s.manager.restore();
  s.downWith("messenger に接続していない");
  await assert.rejects(() => s.manager.stop({ owner: "pm1", server: OLD }), /^Error: messenger に接続していない$/);
  assert.equal(s.manager.list().length, 1);
  assert.equal(s.saved().length, 1);
});

test("stop: 居る server には今までどおり stop を送る（sent: true、note 無し）", async () => {
  const s = setup({ registered: [entry(NEW, "proA1989")], initial: [rec(NEW)] });
  await s.manager.restore();
  assert.deepEqual(await s.manager.stop({ owner: "pm1", server: NEW }), { remote_id: `pm1-cap@${NEW}`, server: NEW, sent: true, forgotten: true });
  assert.deepEqual(s.sent, [{ op: "stop", server: NEW }]);
});

test("send / reply: 宛先が居ない時は、今 登録されている server の名前と host、手当ての案内を error に出す。控えは作らない", async () => {
  const s = setup({ registered: [entry(NEW, "proA1989"), entry("bantou-server-cccccccccc", null)] });
  await s.manager.restore();
  const check = (e: Error): boolean => {
    assert.match(e.message, new RegExp(`server「${OLD}」が agent-messenger に居ない`));
    assert.match(e.message, new RegExp(`今 登録されている server: ${NEW}（host=proA1989）, bantou-server-cccccccccc（host=不明）`));
    assert.match(e.message, /remote_stop/);
    assert.match(e.message, /使う server/);
    return true;
  };
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: OLD, prompt: "x" }), check);
  await assert.rejects(() => s.manager.reply({ owner: "pm1", server: OLD, session_id: "w-1", order: "approve" }), check);
  assert.deepEqual(s.manager.list(), []);
  // 新しい名前へは送れる
  assert.equal((await s.manager.send({ owner: "pm1", server: NEW, prompt: "x" })).remote_id, `pm1-cap@${NEW}`);
});

test("send: 一覧が空・取れない時も案内は出す。宛先が居ない以外の失敗と、範囲の外の error は、そのまま", async () => {
  const none = setup({ registered: [] });
  await assert.rejects(() => none.manager.send({ owner: "pm1", server: OLD, prompt: "x" }), /今 登録されている server は無い/);
  const noList = setup({ registered: [], listFails: true });
  await assert.rejects(() => noList.manager.send({ owner: "pm1", server: OLD, prompt: "x" }), /居ない.*一覧は取れなかった（messenger に接続していない）/);
  const down = setup({ registered: [entry(NEW, "h")] });
  down.downWith("send failed");
  await assert.rejects(() => down.manager.send({ owner: "pm1", server: NEW, prompt: "x" }), /^Error: send failed$/);
  const scoped = setup({ registered: [entry(NEW, "h")], servers: [OLD] });
  await assert.rejects(() => scoped.manager.send({ owner: "pm1", server: NEW, prompt: "x" }), /この session の servers に無い/);
});

test("名前が変わった後の手当ての通し: 古い名前の控えを remote_stop で消し、新しい名前で送り直す", async () => {
  const s = setup({ registered: [entry(NEW, "proA1989")], initial: [rec(OLD)] });
  await s.manager.restore();
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: OLD, prompt: "x" }), /居ない/);
  assert.equal((await s.manager.stop({ owner: "pm1", server: OLD })).forgotten, true);
  await s.manager.send({ owner: "pm1", server: NEW, prompt: "x" });
  assert.deepEqual(s.manager.list().map((r) => r.remote_id), [`pm1-cap@${NEW}`]);
});
