import assert from "node:assert/strict";
import { test } from "node:test";
import { isPeerNotFound, type RemoteRecord } from "../src/remotes.js";
import { createStartedRemotes as createRemoteManager } from "./helpers/started-manager.js";
import type { ServerLink, ServerListEntry } from "../src/server-link.js";
import { createWorkerTracker } from "../src/worker-ws.js";

/** agent-messenger の broker が、居ない宛先に返す文（client が `Failed to send: ` を前に付ける）。 */
const notFound = (to: string): string => `Failed to send: Peer "${to}" not found (no id or name matches)`;

const OLD = "bantou-server-aaaaaaaaaa";
const NEW = "bantou-server-bbbbbbbbbb";
const OLD_OTHER = "bantou-server-dddddddddd";

/** registered に在る名前へは届く。無い名前へは broker の「not found」で失敗する。down を立てると、どの宛先も別の失敗になる。 */
function setup(o: { registered: ServerListEntry[]; initial?: RemoteRecord[]; servers?: string[]; listFails?: boolean }) {
  const sent: Array<{ op: string; server: string }> = [];
  let down: string | undefined;
  /** 立てると、次の stop の送信が gate を待つ（並行の stop を作る）。 */
  let gate: Promise<void> | undefined;
  const deliver = (op: string) => async (server: string): Promise<void> => {
    if (op === "stop" && gate) await gate;
    if (down !== undefined) throw new Error(down);
    if (!o.registered.some((s) => s.name === server)) throw new Error(notFound(server));
    sent.push({ op, server });
  };
  const link = {
    name: "bantou-center-0123456789",
    connected: () => true,
    launch: deliver("launch"),
    stop: deliver("stop"),
    reply: deliver("reply"),
    // protocol 2.1.0（center-info）の link でも同じ偽物で動くように置く（この test では使わない）
    sendCenterInfo: async () => {},
    onCenterInfoRequest: () => {},
    targetOf: async (server: string) => (o.registered.some((s) => s.name === server) ? { ok: true, name: server, peerId: `id-${server}` } : { ok: false, why: "表に居ない", absent: true }),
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
  return { manager, sent, tracker, saved: () => saved, downWith: (m: string | undefined) => void (down = m), holdStops: (p: Promise<void> | undefined) => void (gate = p) };
}

const rec = (server: string, session = "pm1"): RemoteRecord => ({ remote_id: `${session}-cap@${server}`, session, server, serverName: server, createdAt: "2026-12-01T00:00:00.000Z" });
const entry = (name: string, host: string | null): ServerListEntry => ({ name, host, protocol: "2.0.0", last_seen: null });

test("isPeerNotFound: broker の「宛先が居ない」の文だけを当てる", () => {
  assert.equal(isPeerNotFound(new Error(notFound(OLD))), true);
  assert.equal(isPeerNotFound(notFound("proA1989")), true);
  assert.equal(isPeerNotFound(new Error("send failed")), false);
  assert.equal(isPeerNotFound(new Error("messenger に接続していない")), false);
  assert.equal(isPeerNotFound(new Error("Remote broker at http://10.0.0.1:7899 is not reachable")), false);
  assert.equal(isPeerNotFound(new Error("Protocol bantou@9 not found (registered versions: 2.0.0)")), false);
  // 文の一部だけでは当てない（broker の実物の文の全体で見る）
  assert.equal(isPeerNotFound(new Error("Peer x not found")), false);
  assert.equal(isPeerNotFound(new Error('Failed to send: Name "bantou-server-aaaaaaaaaa" is ambiguous (2 peers)')), false);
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
  // 「居ない」は broker の表に居ない事。worker を止めていない事と、戻った時の手当てを言う
  assert.match(r.note ?? "", /worker は止めていない。server が同じ名前で戻ったら、もう一度 remote_stop を送れば止められる/);
  assert.match(r.note ?? "", /broker から一時的に外れている/);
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
    assert.match(e.message, /server「proA1989」が、center が今つないでいる broker（agent-messenger）の表に居ない/);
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
    assert.match(e.message, new RegExp(`server「${OLD}」が、center が今つないでいる broker（agent-messenger）の表に居ない（server が止まっている、broker から一時的に外れている、名前が変わった、のどれか）`));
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

test("send: 使う server の範囲が在っても、error の一覧は全件。範囲外の行に印が付く", async () => {
  const s = setup({ registered: [entry(NEW, "proA1989"), entry(OLD_OTHER, "mini10")], servers: [OLD, OLD_OTHER] });
  await s.manager.restore();
  await assert.rejects(() => s.manager.send({ owner: "pm1", server: OLD, prompt: "x" }), (e: Error) => {
    assert.ok(e.message.includes(`今 登録されている server: ${NEW}（host=proA1989。範囲外。利用者が設定で選び直すまで送れない）, ${OLD_OTHER}（host=mini10）`), e.message);
    return true;
  });
});

test("stop: 同じ名前が 2 つ在る（Name is ambiguous）失敗は、宛先が居ない失敗ではない。投げて控えを残す", async () => {
  const s = setup({ registered: [entry(OLD, "h")], initial: [rec(OLD)] });
  await s.manager.restore();
  s.downWith(`Failed to send: Name "${OLD}" is ambiguous (2 peers)`);
  await assert.rejects(() => s.manager.stop({ owner: "pm1", server: OLD }), /is ambiguous/);
  assert.equal(s.manager.list().length, 1);
  assert.equal(s.saved().length, 1);
});

test("控えを消した後に同じ名前が戻る: remote_stop は届き（sent: true, forgotten: false）、remote_send は控えを作り直して通る", async () => {
  const registered: ServerListEntry[] = [];
  const s = setup({ registered, initial: [rec(OLD)] });
  await s.manager.restore();
  assert.deepEqual(
    (({ sent, forgotten }) => ({ sent, forgotten }))(await s.manager.stop({ owner: "pm1", server: OLD })),
    { sent: false, forgotten: true },
  );
  // server が同じ名前で broker に戻った
  registered.push(entry(OLD, "proA1989"));
  assert.deepEqual(await s.manager.stop({ owner: "pm1", server: OLD }), { remote_id: `pm1-cap@${OLD}`, server: OLD, sent: true, forgotten: false });
  assert.deepEqual(s.sent, [{ op: "stop", server: OLD }]);
  assert.equal((await s.manager.send({ owner: "pm1", server: OLD, prompt: "x" })).sent, true);
  assert.deepEqual(s.manager.list().map((r) => r.remote_id), [`pm1-cap@${OLD}`]);
  assert.equal(s.saved().length, 1);
});

test("stop: 同じ owner・server の stop が並行しても、別の控え（末尾）を消さない", async () => {
  const s = setup({ registered: [entry(OLD, "h"), entry(NEW, "h2")], initial: [rec(OLD), rec(NEW, "pm2")] });
  await s.manager.restore();
  let open!: () => void;
  s.holdStops(new Promise<void>((r) => (open = r)));
  const both = Promise.all([s.manager.stop({ owner: "pm1", server: OLD }), s.manager.stop({ owner: "pm1", server: OLD })]);
  open();
  const [a, b] = await both;
  assert.deepEqual([a.forgotten, b.forgotten].sort(), [false, true]);
  assert.deepEqual(s.manager.list().map((r) => r.remote_id), [`pm2-cap@${NEW}`], "他の session の控えは残る");
  assert.deepEqual(s.saved().map((r) => r.remote_id), [`pm2-cap@${NEW}`]);
});

test("stop: 並行の stop が両方「宛先が居ない」の時、2 つ目（forgotten: false）の note は「控えは消した」と言わない", async () => {
  const s = setup({ registered: [], initial: [rec(OLD)] });
  await s.manager.restore();
  let open!: () => void;
  s.holdStops(new Promise<void>((r) => (open = r)));
  const both = Promise.all([s.manager.stop({ owner: "pm1", server: OLD }), s.manager.stop({ owner: "pm1", server: OLD })]);
  open();
  const rs = await both;
  const first = rs.find((r) => r.forgotten)!;
  const second = rs.find((r) => !r.forgotten)!;
  assert.equal(first.sent, false);
  assert.equal(second.sent, false);
  assert.match(first.note ?? "", /stop は送れなかった（控えは消した。worker は止めていない/);
  assert.match(second.note ?? "", /stop は送れなかった（控えは、並行した先の remote_stop が消した。worker は止めていない/);
  assert.deepEqual(s.manager.list(), []);
});
