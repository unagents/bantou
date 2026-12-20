import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { groupAlive, killWorkerGroup, orphanGroupAlive, processStartTime, readRunning } from "../../../../server/utils/bantou/running";

const FIX = fileURLToPath(new URL("../../../fixtures/crash-job.ts", import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 親の server が SIGKILL された後の掃除: Codex の app-server（とその孫）にも、running の記録と WORKER_MARK_ENV の印で効く（実際に起こして確かめる）。 */
test("SIGKILL の後の掃除: server が SIGKILL された後、Codex の app-server と孫を running の記録と印で止める。印の無い別の group は止めない", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-orphan-test-"));
  // 印の無い無関係の group。止められてはならない
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  const fx = spawn(process.execPath, ["--import", "tsx", FIX, ws], { stdio: "ignore", env: { ...process.env } });
  let head: number | undefined;
  try {
    let rec;
    for (let i = 0; i < 200 && rec?.pid === undefined; i++) { await sleep(50); rec = (await readRunning(ws)).find((r) => r.worker_id === "w-orph1"); }
    assert.ok(rec?.pid !== undefined, "onSpawn の pid が running の記録に入る");
    head = rec.pid;
    for (let i = 0; i < 100; i++) { await sleep(50); try { await readFile(join(ws, "gc.pid"), "utf8"); break; } catch { /* まだ */ } }
    const gc = Number(await readFile(join(ws, "gc.pid"), "utf8"));
    const started = rec.pid_started ?? processStartTime(head);
    assert.ok(started !== undefined);
    // 親の server の SIGKILL
    fx.kill("SIGKILL");
    await new Promise((r) => fx.once("exit", r));
    await sleep(300);
    assert.equal(groupAlive(head), true, "server が居なくても app-server の group は残る");
    // 次の起動の掃除（daemon と同じ関数・同じ記録）
    const logs: string[] = [];
    const r = await killWorkerGroup(head, started, 500, (m) => void logs.push(m), undefined, undefined, { workerId: "w-orph1" });
    assert.ok(r === "gone" || r === "orphan", `${r}: ${logs.join(" / ")}`);
    await sleep(300);
    assert.equal(groupAlive(head), false, "app-server の group が止まった");
    assert.throws(() => process.kill(gc, 0), "孫も止まった");
    assert.equal(bystander.exitCode === null && bystander.signalCode === null, true, "印の無い別の group は止まらない");
    // 頭が居ない group の掃除は、印が合わなければ止めない（別の worker の id）
    assert.equal(orphanGroupAlive(bystander.pid!), false);
  } finally {
    if (head !== undefined) { try { process.kill(-head, "SIGKILL"); } catch { /* 居ない */ } }
    bystander.kill("SIGKILL");
    fx.kill("SIGKILL");
    await rm(ws, { recursive: true, force: true });
  }
});
