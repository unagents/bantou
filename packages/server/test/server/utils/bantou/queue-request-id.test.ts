// #85: 同じ cap の同じ requestId の launch は queue に 1 回だけ入れる（二重起動の防止）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkQueue, type Job } from "../../../../server/utils/bantou/queue";
import type { WorkerRunInput } from "../../../../server/utils/bantou/worker";

type TestJob = Job & { finish(): void; started: boolean; cancelledCalled: number };

/** 手で終わらせられる job。requestId が undefined なら input に載せない。 */
function makeJob(kind: "launch" | "reply", parentId: string, workerId: string, requestId?: string): TestJob {
  let done!: () => void;
  const p = new Promise<void>((r) => (done = r));
  const input = { workerId, parentId, ...(requestId !== undefined ? { requestId } : {}) } as unknown as WorkerRunInput;
  const job: TestJob = {
    kind,
    parentId,
    workerId,
    input,
    started: false,
    cancelledCalled: 0,
    start: () => {
      job.started = true;
      return p;
    },
    abort: () => done(),
    cancelled() {
      job.cancelledCalled++;
    },
    finish: () => done(),
  };
  return job;
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
const mk = (maxParallel: number, logs: string[] = []) => createWorkQueue({ maxParallel, cpus: () => 4, loadavg1: () => 0, pollMs: 10, log: (m) => logs.push(m) });

test("稼働中の launch と同じ parentId + requestId の launch は入れない（cancelled を 1 回呼ぶ）", async () => {
  const logs: string[] = [];
  const q = mk(2, logs);
  const a = makeJob("launch", "cap-1", "w-a", "req-1");
  const b = makeJob("launch", "cap-1", "w-b", "req-1");
  q.submit(a);
  q.submit(b);
  await tick();
  assert.equal(a.started, true);
  assert.equal(b.started, false);
  assert.equal(b.cancelledCalled, 1);
  assert.equal(a.cancelledCalled, 0);
  assert.deepEqual(q.counts(), { running: 1, queued: 0 });
  assert.ok(logs.some((m) => m.includes("同じ requestId") && m.includes("w-b")));
  // requestId の値は log に出さない
  assert.ok(!logs.some((m) => m.includes("req-1")));
  a.finish();
  await tick();
  assert.equal(b.started, false);
  q.close();
});

test("待っている launch と同じ parentId + requestId の launch は入れない", async () => {
  const q = mk(1);
  const block = makeJob("launch", "cap-0", "w-0");
  const a = makeJob("launch", "cap-1", "w-a", "req-1");
  const b = makeJob("launch", "cap-1", "w-b", "req-1");
  q.submit(block);
  q.submit(a);
  q.submit(b);
  await tick();
  assert.deepEqual(q.counts(), { running: 1, queued: 1 });
  assert.deepEqual(q.waiting().map((j) => j.workerId), ["w-a"]);
  assert.equal(b.cancelledCalled, 1);
  block.finish();
  await tick();
  assert.equal(a.started, true);
  assert.equal(b.started, false);
  a.finish();
  await tick();
  q.close();
});

test("cap が違う・requestId が違う・requestId が無い launch は今まで通り全部起こす", async () => {
  const q = mk(8);
  const jobs = [
    makeJob("launch", "cap-1", "w-1", "req-1"),
    makeJob("launch", "cap-2", "w-2", "req-1"),
    makeJob("launch", "cap-1", "w-3", "req-2"),
    makeJob("launch", "cap-1", "w-4"),
    makeJob("launch", "cap-1", "w-5"),
  ];
  for (const j of jobs) q.submit(j);
  await tick();
  assert.deepEqual(jobs.map((j) => j.started), [true, true, true, true, true]);
  assert.deepEqual(jobs.map((j) => j.cancelledCalled), [0, 0, 0, 0, 0]);
  for (const j of jobs) j.finish();
  await tick();
  q.close();
});

test("reply の起こし直しは、記録の requestId を持っていても外さない", async () => {
  const q = mk(4);
  const launch = makeJob("launch", "cap-1", "w-a", "req-1");
  q.submit(launch);
  await tick();
  launch.finish();
  await tick();
  // 同じ worker への reply が 2 本（どちらも記録の requestId を持ち回る）
  const r1 = makeJob("reply", "cap-1", "w-a", "req-1");
  const r2 = makeJob("reply", "cap-1", "w-a", "req-1");
  q.submit(r1);
  q.submit(r2);
  await tick();
  assert.equal(r1.started, true);
  assert.equal(r1.cancelledCalled, 0);
  assert.equal(r2.cancelledCalled, 0);
  // 同じ worker の run が終わるまで 2 本目は待つ（今までの規則）
  assert.equal(r2.started, false);
  r1.finish();
  await tick();
  assert.equal(r2.started, true);
  r2.finish();
  await tick();
  q.close();
});

test("稼働中の reply（requestId を持ち回る）が在っても、同じ requestId の launch の照合の相手にしない", async () => {
  const q = mk(4);
  const reply = makeJob("reply", "cap-1", "w-a", "req-1");
  q.submit(reply);
  await tick();
  // queue は稼働中 / 待ちの launch だけを見る。終わった launch の再送は worker の start が記録（state）で止める
  const again = makeJob("launch", "cap-1", "w-b", "req-1");
  q.submit(again);
  await tick();
  assert.equal(again.started, true);
  assert.equal(again.cancelledCalled, 0);
  reply.finish();
  again.finish();
  await tick();
  q.close();
});

test("cancelled が例外を投げても submit は投げず、先の launch は動き続ける", async () => {
  const logs: string[] = [];
  const q = mk(2, logs);
  const a = makeJob("launch", "cap-1", "w-a", "req-1");
  const b = makeJob("launch", "cap-1", "w-b", "req-1");
  b.cancelled = () => {
    throw new Error("boom");
  };
  q.submit(a);
  assert.doesNotThrow(() => q.submit(b));
  await tick();
  assert.equal(a.started, true);
  assert.equal(b.started, false);
  assert.ok(logs.some((m) => m.includes("boom")));
  a.finish();
  await tick();
  q.close();
});
