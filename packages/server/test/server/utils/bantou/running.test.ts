import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPendingPersister, takePending, PENDING_FILE } from "../../../../server/utils/bantou/pending";
import { createRunningBook, processAlive, readRunning, RUNNING_FILE } from "../../../../server/utils/bantou/running";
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
