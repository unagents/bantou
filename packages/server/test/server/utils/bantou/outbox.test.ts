import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { brokerHolds, createOutbox } from "../../../../server/utils/bantou/outbox";

const mk = async (over: Record<string, unknown> = {}) => {
  const ws = await mkdtemp(join(tmpdir(), "outbox-"));
  const clock = { t: 1_000_000 };
  const sent: Array<{ to: string; text: string }> = [];
  const state = { down: new Set<string>(), ver: "0.14.3" as string | undefined, alive: true, nextId: "peer-1" };
  const logs: string[] = [];
  const build = () =>
    createOutbox({
      workspace: ws,
      send: async (to, text) => {
        if (state.down.has(to)) throw new Error(`Peer "${to}" not found`);
        sent.push({ to, text });
        return { to_id: state.nextId };
      },
      brokerVersion: async () => state.ver,
      peerAlive: async () => state.alive,
      log: (m) => logs.push(m),
      now: () => clock.t,
      ...over,
    });
  return { ws, clock, sent, state, logs, build, files: async () => (await readdir(join(ws, "outbox")).catch(() => [])).filter((f) => f.endsWith(".json")) };
};
const item = (id: string, to = "cap", w = "w1") => ({ id, to, worker_id: w, body: { status: "success", content: "x", "report-id": id, "worker-id": w } });

test("brokerHolds", () => {
  assert.equal(brokerHolds("0.14.2"), true);
  assert.equal(brokerHolds("0.14.3"), true);
  assert.equal(brokerHolds("0.15.0"), true);
  assert.equal(brokerHolds("0.14.1"), false);
  assert.equal(brokerHolds("0.10.0"), false);
  assert.equal(brokerHolds(undefined), false);
});

test("名前が居ない間は残り、戻った後に 1 通だけ report-id 付きで届いて file が消える", async () => {
  const m = await mk();
  const ob = await m.build();
  m.state.down.add("cap");
  await ob.enqueue(item("r-w1-1"));
  await ob.flush();
  assert.equal(m.sent.length, 0);
  assert.equal((await m.files()).length, 1);
  await ob.flush(); // 間隔の前は送らない
  m.state.down.clear();
  m.clock.t += 5_000;
  await ob.flush();
  assert.equal(m.sent.length, 1);
  assert.equal(JSON.parse(m.sent[0]!.text)["report-id"], "r-w1-1");
  assert.equal((await m.files()).length, 0);
  await rm(m.ws, { recursive: true });
});

test("daemon を起こし直しても残って届く（has で想定外の知らせを抑止できる）", async () => {
  const m = await mk();
  const a = await m.build();
  m.state.down.add("cap");
  await a.enqueue(item("r-w1-1"));
  a.close();
  const b = await m.build();
  assert.equal(b.has("w1"), true);
  m.state.down.clear();
  await b.flush();
  assert.equal(m.sent.length, 1);
  assert.equal((await m.files()).length, 0);
  await rm(m.ws, { recursive: true });
});

test("古い broker: 成功の後に登録が消えたら同じ id で送り直す。在れば消す", async () => {
  const m = await mk();
  m.state.ver = "0.14.1";
  const ob = await m.build();
  await ob.enqueue(item("r-w1-1"));
  await ob.flush();
  assert.equal(m.sent.length, 1);
  assert.equal((await m.files()).length, 1);
  m.clock.t += 121_000;
  m.state.alive = false;
  await ob.flush();
  assert.equal(m.sent.length, 2);
  assert.equal(m.sent[1]!.text, m.sent[0]!.text);
  m.clock.t += 121_000;
  m.state.alive = true;
  await ob.flush();
  assert.equal(m.sent.length, 2);
  assert.equal((await m.files()).length, 0);
  await rm(m.ws, { recursive: true });
});

test("0.14.2 以後は送り直さず、成功で消す", async () => {
  const m = await mk();
  m.state.ver = "0.14.2";
  const ob = await m.build();
  await ob.enqueue(item("r-w1-1"));
  await ob.flush();
  m.clock.t += 500_000;
  m.state.alive = false;
  await ob.flush();
  assert.equal(m.sent.length, 1);
  assert.equal((await m.files()).length, 0);
  await rm(m.ws, { recursive: true });
});

test("質問の message も同じ。1 つの cap の詰まりが他を止めず、同じ cap は順番", async () => {
  const m = await mk();
  const ob = await m.build();
  m.state.down.add("capA");
  await ob.enqueue({ id: "a1", to: "capA", worker_id: "w1", body: { "session-id": "s", status: "ask", content: "?", "report-id": "a1", "worker-id": "w1" } });
  m.clock.t += 10;
  await ob.enqueue(item("b1", "capB", "w2"));
  m.clock.t += 10;
  await ob.enqueue(item("b2", "capB", "w3"));
  await ob.flush();
  assert.deepEqual(m.sent.map((s) => JSON.parse(s.text)["report-id"]), ["b1", "b2"]);
  m.state.down.clear();
  m.clock.t += 5_000;
  await ob.flush();
  assert.equal(JSON.parse(m.sent[2]!.text)["session-id"], "s");
  await rm(m.ws, { recursive: true });
});

test("期限（7 日）と上限（古い物から）", async () => {
  const m = await mk({ maxPerCap: 2, maxTotal: 3 });
  const ob = await m.build();
  m.state.down.add("cap");
  m.state.down.add("c2");
  for (const [i, id] of ["o1", "o2", "o3"].entries()) {
    m.clock.t += 1000 + i;
    await ob.enqueue(item(id));
  }
  assert.deepEqual(ob.pending().map((p) => p.id).sort(), ["o2", "o3"]);
  m.clock.t += 8 * 24 * 3600_000;
  await ob.flush();
  assert.equal(ob.pending().length, 0);
  assert.ok(m.logs.some((l) => l.includes("捨てた")));
  const m2 = await mk({ maxPerCap: 10, maxTotal: 3 });
  const o2 = await m2.build();
  m2.state.down.add("c1");
  m2.state.down.add("c2");
  for (const [i, to] of ["c1", "c2", "c1", "c2"].entries()) {
    m2.clock.t += 1000;
    await o2.enqueue(item(`t${i}`, to));
  }
  assert.deepEqual(o2.pending().map((p) => p.id).sort(), ["t1", "t2", "t3"]);
  await rm(m.ws, { recursive: true });
  await rm(m2.ws, { recursive: true });
});

test("壊れた file があっても起動でき、捨てる", async () => {
  const m = await mk();
  await mkdir(join(m.ws, "outbox"), { recursive: true });
  await writeFile(join(m.ws, "outbox", "bad.json"), "{not json");
  await writeFile(join(m.ws, "outbox", "bad2.json"), JSON.stringify({ id: "other" }));
  const ob = await m.build();
  assert.equal(ob.pending().length, 0);
  assert.equal((await m.files()).length, 0);
  await rm(m.ws, { recursive: true });
});

test("outbox: 同じ理由（ambiguous など）で送れない状態が続いても、log は 1 回だけ（理由が変われば出す）", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const ws = await mkdtemp(join(tmpdir(), "bantou-outbox-log-"));
  try {
    let t = 1_000_000;
    let reason = 'Peer "cap-x" is ambiguous';
    const logs: string[] = [];
    const box = await createOutbox({
      workspace: ws,
      send: async () => {
        throw new Error(reason);
      },
      brokerVersion: async () => "0.14.2",
      peerAlive: async () => true,
      log: (m) => void logs.push(m),
      now: () => t,
    });
    await box.enqueue({ id: "r-a", to: "cap-x", worker_id: "w-a", body: {} });
    for (let i = 0; i < 30; i++) {
      t += 61_000;
      await box.flush();
    }
    assert.equal(logs.filter((l) => l.includes("送れない")).length, 4, "30 分で 3 回の間隔 + 最初の 1 回");
    reason = 'Peer "cap-x" not found';
    t += 61_000;
    await box.flush();
    assert.ok(logs[logs.length - 1]!.includes("not found"));
    box.close();
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
