import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPendingPersister, takePending, PENDING_FILE } from "../../../../server/utils/bantou/pending";
import { spawn } from "node:child_process";
import { createRunningBook, killWorkerGroup, processAlive, processStartTime, readRunning, RUNNING_FILE } from "../../../../server/utils/bantou/running";
import { createNoticeBox, NOTICES_FILE } from "../../../../server/utils/bantou/notices";
import { workerDir } from "../../../../server/utils/bantou/paths";
import type { Job } from "../../../../server/utils/bantou/queue";

test("running: 足すと file に持ち、pid を足し、消すと file が無くなる。readRunning で読める", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-running-test-"));
  try {
    const b = createRunningBook(ws, () => {});
    b.add({ parent_id: "cap-1", worker_id: "w-a", sender: "center", started_at: "2026-12-10T00:00:00.000Z" });
    b.setPid("w-a", 123);
    await b.flush();
    assert.deepEqual(await readRunning(ws), [{ parent_id: "cap-1", worker_id: "w-a", sender: "center", started_at: "2026-12-10T00:00:00.000Z", pid: 123 }]);
    assert.equal((await stat(join(ws, RUNNING_FILE))).mode & 0o777, 0o600);
    b.remove("w-a");
    await b.flush();
    await assert.rejects(stat(join(ws, RUNNING_FILE)));
    assert.deepEqual(await readRunning(ws), []);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("running: processAlive は自分の pid で true、pid 無しで false", () => {
  assert.equal(processAlive(process.pid), true);
  assert.equal(processAlive(undefined), false);
});

test("pending: 変わるたびに待ちを file に持ち（takePending で戻せる）、空になると file を消す", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-pending-test-"));
  try {
    const input = { workerId: "w-1", dir: workerDir(ws, "cap-1", "w-1"), parentId: "cap-1", ws: "ws://h/ws", sessionId: "s", prompt: "p", mode: "new" as const };
    let jobs: Job[] = [{ kind: "launch", parentId: "cap-1", workerId: "w-1", input, start: async () => {}, abort() {} }];
    const p = createPendingPersister(ws, () => jobs, () => {});
    p.changed();
    p.changed();
    await p.flush();
    assert.deepEqual((await takePending(ws)).jobs, [{ kind: "launch", input }]);
    assert.ok((await readFile(join(ws, PENDING_FILE), "utf8")).includes("w-1"));
    jobs = [];
    p.changed();
    await p.flush();
    await assert.rejects(stat(join(ws, PENDING_FILE)));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("running: pid の起動時刻が記録と違えば（pid の使い回し）居ないと見なす。同じなら居る", () => {
  const started = processStartTime(process.pid);
  assert.ok(started !== undefined, "自分の起動時刻を読める");
  assert.equal(processStartTime(process.pid), started, "読むたびに同じ");
  assert.equal(processAlive(process.pid, started), true);
  assert.equal(processAlive(process.pid, "別の起動時刻"), false);
  assert.equal(processAlive(process.pid, started, () => "x"), false);
});

test("running: setPid は起動時刻も持ち、setStopReason は残っている記録に止めた訳を書く", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-running-test-"));
  try {
    const b = createRunningBook(ws, () => {});
    b.add({ parent_id: "cap-1", worker_id: "w-a", started_at: "2026-12-10T00:00:00.000Z" });
    b.setPid("w-a", process.pid);
    b.setStopReason("SIGTERM");
    await b.flush();
    const [r] = await readRunning(ws);
    assert.equal(r?.pid_started, processStartTime(process.pid));
    assert.equal(r?.stop_reason, "SIGTERM");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("running: killWorkerGroup は detached の process group に SIGTERM を送り、終わらなければ SIGKILL で止める", async () => {
  // test が自分で起こす process だけを止める
  const soft = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  const hard = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const ss = processStartTime(soft.pid!);
    const hs = processStartTime(hard.pid!);
    assert.equal(processAlive(soft.pid, ss), true);
    const softExit = new Promise((r) => soft.once("exit", (_c, sig) => r(sig)));
    const hardExit = new Promise((r) => hard.once("exit", (_c, sig) => r(sig)));
    assert.equal(await killWorkerGroup(soft.pid!, ss, 2000), true);
    assert.equal(await softExit, "SIGTERM");
    assert.equal(await killWorkerGroup(hard.pid!, hs, 300), true);
    assert.equal(await hardExit, "SIGKILL");
  } finally {
    for (const c of [soft, hard]) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  }
});

test("notices: 送れなかった知らせは file に残り、次の送りで送れたら消える。新しい box（次の起動）でも file から読んで送る", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-notices-test-"));
  try {
    let fail = true;
    const sent: string[] = [];
    const send = async (to: string, b: { content: string }): Promise<void> => {
      if (fail) throw new Error("繋がらない");
      sent.push(`${to} ${b.content}`);
    };
    const box = await createNoticeBox({ workspace: ws, send, log: () => {} });
    await box.add({ key: "k1", to: "cap-1", worker_id: "w-a", content: "止まった" });
    await box.add({ key: "k1", to: "cap-1", worker_id: "w-a", content: "止まった" });
    await box.sendAll();
    assert.deepEqual(sent, []);
    assert.ok((await readFile(join(ws, NOTICES_FILE), "utf8")).includes("w-a"), "送れなかった物は file に残る");
    box.close();
    const box2 = await createNoticeBox({ workspace: ws, send, log: () => {} });
    assert.equal(box2.pending().length, 1);
    fail = false;
    await box2.sendAll();
    assert.deepEqual(sent, ["cap-1 止まった"], "重ねて足しても 1 回だけ送る");
    await assert.rejects(stat(join(ws, NOTICES_FILE)), "送れたら消える");
    box2.close();
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("notices: 一定の間隔で送り直す。最初に持ってから上限を越えた物は捨てる", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-notices-test-"));
  try {
    let fail = true;
    const sent: string[] = [];
    const box = await createNoticeBox({
      workspace: ws,
      send: async (to) => {
        if (fail) throw new Error("x");
        sent.push(to);
      },
      log: () => {},
      retryMs: 20,
      maxAgeMs: 60_000,
    });
    await box.add({ key: "new", to: "cap-1", worker_id: "w-a", content: "c" });
    await box.add({ key: "old", to: "cap-2", worker_id: "w-b", content: "c", created_at: new Date(Date.now() - 120_000).toISOString() });
    box.start();
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(sent, []);
    fail = false;
    for (let i = 0; i < 100 && box.pending().length > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(sent, ["cap-1"], "期限を越えた物は送らずに捨てる");
    box.close();
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
