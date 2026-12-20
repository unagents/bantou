// AP9-2b: plugin を指した remote_send（protocol 2.5.0）。本物の server-link + 偽の client / 偽の server で、
// server-info の形（2.4.0 の旧い形・一覧つき・一覧が崩れた形・答えない・途中で入れ替わる）ごとに、送る / 断るを確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServerMessage as parse23 } from "../../protocol/test/fixtures/v2.3.0/guards.js";
import { parseServerMessage as parse24 } from "../../protocol/test/fixtures/v2.4.0/guards.js";
import { createRemoteManager, type RemoteRecord } from "../src/remotes.js";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer } from "../src/server-link.js";
import { createWorkerTracker } from "../src/worker-ws.js";

const SRV = "bantou-server-aaaaaaaaaa";
const WS = "ws://10.0.0.5:7910/ws/worker?token=tok";
const info = (extra: Record<string, unknown> = {}, version = "2.5.0"): string => JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version, ...extra });
const LIST = [
  { id: "claude", available: true, models: [{ id: "opus", label: "Opus" }] },
  { id: "codex", available: true, models: [{ id: "gpt-x", label: "GPT X" }, { id: "gpt-y", label: "GPT Y" }] },
  { id: "jai", available: false, reason: { code: "sdk-missing", message: "SDK がない" }, models: [] },
];

type Answer = (n: number) => string | undefined;

function setup(answer: Answer, o: { peerId?: (n: number) => string; initial?: RemoteRecord[] } = {}) {
  let handler: (m: LinkInbound) => void | Promise<void> = () => {};
  const sent: Array<{ to: string; body: Record<string, unknown> }> = [];
  let infoCount = 0;
  const client: LinkClient = {
    connect: async () => {},
    close: async () => {},
    send: async (to, text) => {
      const body = JSON.parse(text) as Record<string, unknown>;
      sent.push({ to, body });
      if (body.order === "server-info") {
        const n = ++infoCount;
        const a = answer(n);
        if (a !== undefined) setTimeout(() => void handler({ from_name: SRV, from_id: o.peerId?.(n) ?? "id-1", text: a }), 1);
      }
      return {};
    },
    listPeers: async () => [{ id: o.peerId ? o.peerId(infoCount) : "id-1", name: SRV } as LinkPeer],
    onMessage: (h) => {
      handler = h;
      return () => {};
    },
    peer: { id: "center-1" },
  };
  const link = createServerLink({ name: "c", log: () => {}, clientFactory: () => client });
  let saved: RemoteRecord[] = o.initial ?? [];
  const manager = createRemoteManager({
    link,
    store: { load: async () => structuredClone(saved), save: async (x: RemoteRecord[]) => void (saved = structuredClone(x)) },
    log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    wsUrl: () => WS,
    workerArgs: () => ["--foo"],
    summaryCheckMs: 0,
  });
  const launches = (): Array<Record<string, unknown>> => sent.filter((s) => s.body.order === "launch").map((s) => s.body);
  return { link, manager, sent, launches, saved: () => saved, infoCount: () => infoCount };
}

const base = { owner: "pm1", server: SRV, prompt: "do" };
const ready = async (s: ReturnType<typeof setup>): Promise<void> => {
  await s.link.connect();
  await s.manager.restore();
};

test("今まで: agent 無しは pluginId / modelId を付けず、server-info も聞かない。model・workerArgs は今のまま", async () => {
  const s = setup(() => undefined);
  await ready(s);
  await s.manager.send({ ...base, model: "opus" });
  const l = s.launches()[0]!;
  assert.equal("pluginId" in l, false);
  assert.equal("modelId" in l, false);
  assert.equal(l.model, "opus");
  assert.deepEqual(l.workerArgs, ["--foo"]);
  assert.equal(s.infoCount(), 0);
  assert.equal("agent" in s.saved()[0]!, false);
});

test("一覧つき: supported で model_id が在れば pluginId・modelId を載せて送る。model は載せず、控えに agent を残す", async () => {
  const s = setup(() => info({ plugins: LIST }));
  await ready(s);
  const r = await s.manager.send({ ...base, agent: "codex", model_id: "gpt-y" });
  assert.deepEqual(r, { remote_id: "pm1-cap@" + SRV, server: SRV, agent: "codex", model_id: "gpt-y", sent: true });
  const l = s.launches()[0]!;
  assert.equal(l.pluginId, "codex");
  assert.equal(l.modelId, "gpt-y");
  assert.equal("model" in l, false);
  assert.equal("workerArgs" in l, false, "claude 以外には workerArgs を載せない");
  assert.equal(s.saved()[0]!.agent, "codex");
  assert.equal(s.saved()[0]!.model_id, "gpt-y");
});

test("agent: claude も一覧に在れば新しい形で送れる（workerArgs は今の通り）。控えの agent は次の指定なしの依頼で消える", async () => {
  const s = setup(() => info({ plugins: LIST }));
  await ready(s);
  await s.manager.send({ ...base, agent: "claude", model_id: "opus" });
  assert.equal(s.launches()[0]!.pluginId, "claude");
  assert.deepEqual(s.launches()[0]!.workerArgs, ["--foo"]);
  await s.manager.send(base);
  assert.equal("agent" in s.saved()[0]!, false);
});

test("2.4.0 の旧い形（plugins 無し）: claude も他も断る。launch は送らない", async () => {
  const s = setup(() => info({}, "2.4.0"));
  await ready(s);
  await assert.rejects(() => s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" }), /動かせるか分からない。server を更新してから/);
  assert.equal(s.launches().length, 0);
  // claude は今までの形で送る: pluginId・modelId を入れず、選んだ値を model に入れる（旧い server は知らない項目を無視して既定のモデルにしてしまう）
  await s.manager.send({ ...base, agent: "claude", model_id: "opus" });
  const l = s.launches()[0]!;
  assert.equal(l.model, "opus");
  assert.equal("pluginId" in l, false);
  assert.equal("modelId" in l, false);
  // v2.3.0・v2.4.0 の guard が読んで、選んだモデルの値が model として届く
  for (const parse of [parse23, parse24]) {
    const m = parse(JSON.stringify(l)) as { order?: string; model?: string } | undefined;
    assert.equal(m?.order, "launch");
    assert.equal(m?.model, "opus");
  }
});

test("一覧が崩れた形: unknown として断る（Claude に替えない）", async () => {
  const s = setup(() => info({ plugins: [{ id: "codex", available: true }] }));
  await ready(s);
  await assert.rejects(() => s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" }), /server を更新してから/);
  assert.equal(s.launches().length, 0);
});

test("unavailable: 理由をそのまま、今使える agent と model_id を添えて断る", async () => {
  const s = setup(() => info({ plugins: LIST }));
  await ready(s);
  await assert.rejects(() => s.manager.send({ ...base, agent: "jai", model_id: "m" }), (e: Error) => /sdk-missing: SDK がない/.test(e.message) && /claude\(model_id: opus\)/.test(e.message) && /codex\(model_id: gpt-x, gpt-y\)/.test(e.message));
  assert.equal(s.launches().length, 0);
});

test("一覧に無い agent は not-listed、model_id が無ければその agent の model_id を添えて断る（別のモデルに替えない）", async () => {
  const s = setup(() => info({ plugins: LIST }));
  await ready(s);
  await assert.rejects(() => s.manager.send({ ...base, agent: "zzz", model_id: "m" }), /not-listed/);
  await assert.rejects(() => s.manager.send({ ...base, agent: "codex", model_id: "nope" }), (e: Error) => /model_id "nope" は無い/.test(e.message) && /gpt-x, gpt-y/.test(e.message));
  assert.equal(s.launches().length, 0);
});

test("答えない server: 時間切れで断る（送らない）", async () => {
  const s = setup(() => undefined);
  await ready(s);
  const t0 = Date.now();
  await assert.rejects(() => s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" }), /server-info の答えが無い/);
  assert.ok(Date.now() - t0 >= 4000);
  assert.equal(s.launches().length, 0);
});

test("古い答えは使わない: 控えが古ければ聞き直す。聞き直しが時間切れなら古い控えでも断る", async () => {
  const s = setup((n) => (n === 1 ? info({ plugins: LIST }) : undefined));
  await ready(s);
  await s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" });
  assert.equal(s.infoCount(), 1);
  // 新しい控えは使い回す
  await s.manager.send({ ...base, agent: "codex", model_id: "gpt-y" });
  assert.equal(s.infoCount(), 1);
  const real = Date.now;
  Date.now = () => real() + 31_000;
  try {
    await assert.rejects(() => s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" }), /server-info の答えが無い/);
  } finally {
    Date.now = real;
  }
  assert.equal(s.infoCount(), 2);
  assert.equal(s.launches().length, 2);
});

test("途中で入れ替わる: 別の peer（id）の控えは使わず聞き直す。聞き直した答えで判断する", async () => {
  // 1 回目の答えは codex 有り・id-1。その後 server が入れ替わり id-2（2.4.0 の旧い形）になった
  let current = "id-1";
  const s = setup((n) => (n === 1 ? info({ plugins: LIST }) : info({}, "2.4.0")), { peerId: (n) => (n >= 2 ? "id-2" : current) });
  await ready(s);
  await s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" });
  current = "id-2";
  // 入れ替わった後は古い控え（id-1）を使わない
  await s.manager.send({ ...base, agent: "codex", model_id: "gpt-x" }).then(
    () => assert.fail("入れ替わった後の旧い server に送ってはいけない"),
    (e: Error) => assert.match(e.message, /server を更新してから/),
  );
  assert.equal(s.launches().length, 1);
});

test("入力の組み合わせ: model_id だけ・agent だけ・model と一緒・不正な id は送る前に断る", async () => {
  const s = setup(() => info({ plugins: LIST }));
  await ready(s);
  await assert.rejects(() => s.manager.send({ ...base, model_id: "opus" }), /agent と一緒/);
  await assert.rejects(() => s.manager.send({ ...base, agent: "codex" }), /model_id が必須/);
  await assert.rejects(() => s.manager.send({ ...base, agent: "codex", model_id: "gpt-x", model: "opus" }), /model（自由入力）と一緒/);
  await assert.rejects(() => s.manager.send({ ...base, agent: "Bad Id", model_id: "x" }), /agent が不正/);
  assert.equal(s.infoCount(), 0);
  assert.equal(s.launches().length, 0);
});

test("古い控え（agent の項目なし）は指定なし = 今の Claude の経路として読む。agent つきの控えも読み戻せる", async () => {
  const old = { remote_id: "pm1-cap@" + SRV, session: "pm1", server: SRV, serverName: SRV, createdAt: "2026-01-01T00:00:00.000Z" };
  const withAgent = { ...old, remote_id: "pm2-cap@" + SRV, session: "pm2", agent: "codex", model_id: "gpt-x" };
  const s = setup(() => undefined, { initial: [old, withAgent] as RemoteRecord[] });
  await ready(s);
  const list = s.manager.list();
  assert.equal(list.find((r) => r.session === "pm1")!.agent, undefined);
  assert.equal(list.find((r) => r.session === "pm2")!.agent, "codex");
});
