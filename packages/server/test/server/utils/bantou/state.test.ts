import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStateStore, dropStateStore, parseWorkerState, stateStore, type WorkerState } from "../../../../server/utils/bantou/state";

const sample = (id: string, session: string, cap = "cap-1"): WorkerState => ({
  worker_id: id,
  session_id: session,
  parent_id: cap,
  ws: "ws://127.0.0.1:1/x",
  model: "sonnet",
  last_started_at: "2026-11-23T00:00:00.000Z",
  last_finished_at: null,
});

async function withWs(fn: (ws: string) => Promise<void>): Promise<void> {
  const ws = await mkdtemp(join(tmpdir(), "bantou-state-test-"));
  try {
    await fn(ws);
  } finally {
    dropStateStore(ws);
    await rm(ws, { recursive: true, force: true });
  }
}

const readFileJson = async (path: string): Promise<{ workers: WorkerState[] }> => JSON.parse(await readFile(path, "utf8")) as { workers: WorkerState[] };

test("state: 記録は <workspace>/<cap の名前>/state.json に cap ごとの 1 file で並べる。worker の dir には置かない", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    assert.deepEqual(await s.list("cap-1"), []);
    await s.put(sample("w-1", "s-1"));
    await s.put(sample("w-2", "s-2"));
    await s.put(sample("w-3", "s-3", "cap-2"));
    assert.deepEqual(await readFileJson(join(ws, "cap-1", "state.json")), { workers: [sample("w-1", "s-1"), sample("w-2", "s-2")] });
    assert.deepEqual(await readFileJson(join(ws, "cap-2", "state.json")), { workers: [sample("w-3", "s-3", "cap-2")] });
    // 一時 file は残らない
    assert.deepEqual((await readdir(join(ws, "cap-1"))).sort(), ["state.json"]);
    // 置き換え（同じ worker は 1 項目）
    await s.put({ ...sample("w-1", "s-1b"), last_finished_at: "2026-11-23T00:01:00.000Z" });
    const f = await readFileJson(join(ws, "cap-1", "state.json"));
    assert.equal(f.workers.length, 2);
    assert.equal(f.workers.find((w) => w.worker_id === "w-1")?.session_id, "s-1b");
    // 読み直し（server の再起動）でも同じ
    assert.deepEqual((await createStateStore(ws).list("cap-1")).map((w) => w.session_id).sort(), ["s-1b", "s-2"]);
  });
});

test("state: state.json は 0600（ws の token・schema の認証の値が生で入る）。毎回の書き直しでも保つ", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    const schema = { type: "http" as const, url: "http://c:1/mcp/schemas", headers: { Authorization: "Bearer x" } };
    await s.put({ ...sample("w-1", "s-1"), schema });
    assert.equal((await stat(join(ws, "cap-1", "state.json"))).mode & 0o777, 0o600);
    await s.put({ ...sample("w-2", "s-2"), schema });
    assert.equal((await stat(join(ws, "cap-1", "state.json"))).mode & 0o777, 0o600);
    assert.deepEqual((await createStateStore(ws).findBySession("s-2"))?.state.schema, schema);
  });
});

test("state（protocol 2.2.0）: headers の無い schema も記録して読み戻せる。形の違う schema の記録は読まない", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    const noAuth = { type: "http" as const, url: "http://c:1/mcp/schemas" };
    await s.put({ ...sample("w-1", "s-1"), schema: noAuth });
    assert.deepEqual((await createStateStore(ws).findBySession("s-1"))?.state.schema, noAuth);
    assert.deepEqual(parseWorkerState({ ...sample("w-1", "s-1"), schema: noAuth })?.schema, noAuth);
    assert.equal(parseWorkerState({ ...sample("w-1", "s-1"), schema: { type: "http", url: "" } }), undefined);
    assert.equal(parseWorkerState({ ...sample("w-1", "s-1"), schema: { ...noAuth, headers: "x" } }), undefined);
  });
});

test("state（protocol 2.3.0）: launch の workerArgs（worker_args）を記録して読み戻せる。無い記録（旧い版）も読める。形の違う worker_args の記録は読まない", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    const workerArgs = ["--settings", "{\"a\":1}", ""];
    await s.put({ ...sample("w-1", "s-1"), worker_args: workerArgs });
    await s.put(sample("w-2", "s-2"));
    assert.deepEqual((await createStateStore(ws).findBySession("s-1"))?.state.worker_args, workerArgs);
    const old = (await createStateStore(ws).findBySession("s-2"))?.state;
    assert.ok(old);
    assert.equal("worker_args" in old, false);
    for (const bad of ["--x", [1], { a: 1 }, null]) assert.equal(parseWorkerState({ ...sample("w-1", "s-1"), worker_args: bad }), undefined, JSON.stringify(bad));
  });
});

test("state: 並行の書き込み（同じ cap の worker が同時に put）でも、全部の記録が file に残る", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    const ids = Array.from({ length: 30 }, (_, i) => `w-${String(i).padStart(10, "0")}`);
    await Promise.all(ids.map((id) => s.put(sample(id, `s-${id}`))));
    const f = await readFileJson(join(ws, "cap-1", "state.json"));
    assert.deepEqual(f.workers.map((w) => w.worker_id).sort(), [...ids].sort());
    // 同じ worker の put が続いた時は、後の put が file に残る
    await Promise.all([s.put({ ...sample(ids[0]!, "first") }), s.put({ ...sample(ids[0]!, "second") })]);
    const f2 = await readFileJson(join(ws, "cap-1", "state.json"));
    assert.equal(f2.workers.find((w) => w.worker_id === ids[0])?.session_id, "second");
    assert.equal(f2.workers.length, ids.length);
  });
});

test("state: 再起動の後の最初の書き込みが並行でも、file に在った記録を消さない（読み込みは cap ごとに 1 回）", async () => {
  await withWs(async (ws) => {
    const before = createStateStore(ws);
    await before.put(sample("w-old1", "s-old1"));
    await before.put(sample("w-old2", "s-old2"));
    const after = createStateStore(ws);
    await Promise.all([after.put(sample("w-new1", "s-new1")), after.put(sample("w-new2", "s-new2")), after.put(sample("w-new3", "s-new3"))]);
    const f = await readFileJson(join(ws, "cap-1", "state.json"));
    assert.deepEqual(f.workers.map((w) => w.worker_id).sort(), ["w-new1", "w-new2", "w-new3", "w-old1", "w-old2"]);
  });
});

test("state: 壊れた項目は読み飛ばし、他の worker の記録は使える。読み飛ばしたら log を出す", async () => {
  await withWs(async (ws) => {
    await mkdir(join(ws, "cap-1"), { recursive: true });
    await writeFile(
      join(ws, "cap-1", "state.json"),
      JSON.stringify({
        workers: [
          sample("w-1", "s-1"),
          { worker_id: "w-2" },
          "not an object",
          null,
          { ...sample("w-3", "s-3"), center: { hosts: [], port: 7910, token: "t" } },
          { ...sample("w-4", "s-4"), center_name: "" },
          { ...sample("../x", "s-5") },
          { ...sample("w-6", "s-6"), parent_id: "cap-other" },
          sample("w-7", "s-7"),
        ],
      }),
    );
    const logs: string[] = [];
    const s = createStateStore(ws, (m) => void logs.push(m));
    assert.deepEqual((await s.list("cap-1")).map((w) => w.worker_id), ["w-1", "w-7"]);
    assert.equal((await s.findBySession("s-7"))?.state.worker_id, "w-7");
    assert.equal(await s.findBySession("s-3"), undefined);
    assert.equal(await s.findBySession("s-6"), undefined);
    assert.ok(logs.some((m) => m.includes("壊れた項目を読み飛ばした") && m.includes("7 件")), logs.join("\n"));
    // 書き直すと、読めた記録と新しい記録が残る
    await s.put(sample("w-8", "s-8"));
    assert.deepEqual((await readFileJson(join(ws, "cap-1", "state.json"))).workers.map((w) => w.worker_id), ["w-1", "w-7", "w-8"]);
  });
});

test("state: file 全体が JSON として不正・形が不正なら、その cap は記録無しとして扱い、他の cap の記録は使える", async () => {
  await withWs(async (ws) => {
    const s0 = createStateStore(ws);
    await s0.put(sample("w-1", "s-1", "cap-good"));
    await mkdir(join(ws, "cap-bad"), { recursive: true });
    await writeFile(join(ws, "cap-bad", "state.json"), "{not json");
    await mkdir(join(ws, "cap-bad2"), { recursive: true });
    await writeFile(join(ws, "cap-bad2", "state.json"), JSON.stringify({ workers: "x" }));
    const logs: string[] = [];
    const s = createStateStore(ws, (m) => void logs.push(m));
    assert.equal((await s.findBySession("s-1"))?.capName, "cap-good");
    assert.deepEqual(await s.list("cap-bad"), []);
    assert.ok(logs.some((m) => m.includes("JSON として不正")));
    assert.ok(logs.some((m) => m.includes("形が不正")));
  });
});

test("state: findBySession は全部の cap の file から探す。旧い workers/<id>/state.json・cap の名前の形でない dir・file は見ない", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    assert.equal(await s.findBySession("s-1"), undefined);
    await s.put(sample("w-1", "s-1", "cap-a"));
    await s.put(sample("w-2", "s-2", "cap-b"));
    // 旧い配置の worker（移さない。reply は「session-id の worker が無い」扱い）
    await mkdir(join(ws, "workers", "w-legacy"), { recursive: true });
    await writeFile(join(ws, "workers", "w-legacy", "state.json"), JSON.stringify(sample("w-legacy", "s-legacy")));
    await mkdir(join(ws, "bad.name"), { recursive: true });
    await writeFile(join(ws, "bad.name", "state.json"), JSON.stringify({ workers: [sample("w-9", "s-9", "bad.name")] }));
    await writeFile(join(ws, "centers.json"), "{}");
    const fresh = createStateStore(ws);
    for (const st of [s, fresh]) {
      const hit = await st.findBySession("s-2");
      assert.equal(hit?.capName, "cap-b");
      assert.equal(hit?.dir, join(ws, "cap-b", "w-2"));
      assert.equal(hit?.state.worker_id, "w-2");
      assert.equal(await st.findBySession("s-legacy"), undefined);
      assert.equal(await st.findBySession("s-9"), undefined);
      assert.equal(await st.findBySession("s-none"), undefined);
    }
  });
});

test("state: findByWorkerId は worker の id で探す（不正な id は探さない）", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    await s.put(sample("w-1", "s-1", "cap-a"));
    await s.put(sample("w-2", "s-2", "cap-b"));
    assert.equal((await createStateStore(ws).findByWorkerId("w-2"))?.dir, join(ws, "cap-b", "w-2"));
    assert.equal(await s.findByWorkerId("w-9"), undefined);
    assert.equal(await s.findByWorkerId("../cap-a"), undefined);
    assert.equal(await s.findByWorkerId(""), undefined);
  });
});

test("state: put は cap の名前・worker の id が不正なら書かずに投げる", async () => {
  await withWs(async (ws) => {
    const s = createStateStore(ws);
    await assert.rejects(s.put(sample("w-1", "s-1", "../x")), /cap の名前が不正/);
    await assert.rejects(s.put(sample("a/b", "s-1")), /worker_id が不正/);
    assert.deepEqual(await readdir(ws), []);
  });
});

test("state: center の名前と center（protocol 2.1.0）を持ち越す。旧い版の記録（どちらも無い）もそのまま読める", async () => {
  await withWs(async (ws) => {
    const center = { hosts: ["192.168.1.200", "fd00::5"], port: 7910, token: "derived" };
    const st: WorkerState = { ...sample("w-1", "s-1"), center_name: "bantou-center-0123456789", center };
    await createStateStore(ws).put(st);
    await createStateStore(ws).put(sample("w-2", "s-2"));
    const s = createStateStore(ws);
    assert.deepEqual((await s.findBySession("s-1"))?.state, st);
    const old = (await s.findBySession("s-2"))?.state;
    assert.equal(old?.center_name, undefined);
    assert.equal(old?.center, undefined);
  });
});

test("state: stateStore は workspace ごとに 1 つ（daemon・worker・bash が同じメモリを使う）", async () => {
  await withWs(async (ws) => {
    assert.equal(stateStore(ws), stateStore(ws));
    await stateStore(ws).put(sample("w-1", "s-1"));
    await stateStore(ws).flush();
    assert.equal((await stateStore(ws).findBySession("s-1"))?.capName, "cap-1");
  });
});

test("state: 終了未確認の印（stop_unconfirmed）は記録して、読み直し（再起動）の後も残る。印の無い記録（正常・旧い版）はそのまま読める。true 以外の値の記録は読まない", async () => {
  await withWs(async (ws) => {
    const marked: WorkerState = { ...sample("w-1", "s-1"), stop_unconfirmed: true };
    await createStateStore(ws).put(marked);
    await createStateStore(ws).put(sample("w-2", "s-2"));
    const s = createStateStore(ws);
    assert.deepEqual((await s.findBySession("s-1"))?.state, marked);
    assert.equal((await s.findByWorkerId("w-1"))?.state.stop_unconfirmed, true);
    const plain = (await s.findBySession("s-2"))?.state;
    assert.deepEqual(plain, sample("w-2", "s-2"));
    assert.equal(plain !== undefined && "stop_unconfirmed" in plain, false);
    assert.equal(parseWorkerState(sample("w-3", "s-3"))?.stop_unconfirmed, undefined);
    for (const bad of [false, "true", 1, null]) assert.equal(parseWorkerState({ ...sample("w-1", "s-1"), stop_unconfirmed: bad }), undefined, JSON.stringify(bad));
  });
});
