import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPendingPersister, takePending, PENDING_FILE } from "../../../../server/utils/bantou/pending";
import { spawn } from "node:child_process";
import { createRunningBook, groupAlive, killWorkerGroup, orphanGroupAlive, orphanGroupVerified, processAlive, processStartTime, readRunning, RUNNING_FILE, WORKER_MARK_ENV, type ProcReader } from "../../../../server/utils/bantou/running";
import { createNoticeBox, NOTICES_FILE } from "../../../../server/utils/bantou/notices";
import { workerDir } from "../../../../server/utils/bantou/paths";
import type { Job } from "../../../../server/utils/bantou/queue";

test("running: 足すと file に持ち、pid を足し、消すと file が無くなる。readRunning で読める", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-running-test-"));
  try {
    const b = createRunningBook(ws, () => {});
    b.add({ parent_id: "cap-1", worker_id: "w-a", sender: "center", started_at: "2026-12-10T00:00:00.000Z" });
    // 実在しない pid（Linux の pid の上限・macOS の上限より大きい）。host に依らず起動時刻は読めない
    const noPid = 2_147_483_646;
    assert.equal(processStartTime(noPid), undefined);
    b.setPid("w-a", noPid);
    await b.flush();
    assert.deepEqual(await readRunning(ws), [{ parent_id: "cap-1", worker_id: "w-a", sender: "center", started_at: "2026-12-10T00:00:00.000Z", pid: noPid }]);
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
    assert.equal(await killWorkerGroup(soft.pid!, ss, 2000), "gone");
    assert.equal(await softExit, "SIGTERM");
    assert.equal(await killWorkerGroup(hard.pid!, hs, 300), "gone");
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

test("running: killWorkerGroup は起動時刻が無い・今の起動時刻を読めない時は kill せず unverified、違う時は kill せず gone", async () => {
  // test が自分で起こす process だけを使う
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const started = processStartTime(c.pid!);
    assert.ok(started !== undefined);
    const logs: string[] = [];
    assert.equal(await killWorkerGroup(c.pid!, undefined, 100, (m) => void logs.push(m)), "unverified");
    assert.equal(await killWorkerGroup(c.pid!, started, 100, (m) => void logs.push(m), () => undefined), "unverified");
    assert.equal(await killWorkerGroup(c.pid!, "別の起動時刻", 100, (m) => void logs.push(m)), "gone", "pid の使い回し（起動時刻が違う）は別の process なので止めない");
    assert.equal(c.exitCode, null);
    assert.equal(c.signalCode, null);
    assert.equal(processAlive(c.pid, started), true, "どれも kill していない");
    assert.ok(logs.some((l) => l.includes("起動時刻が無いので kill しない")));
    assert.ok(logs.some((l) => l.includes("今の起動時刻を読めないので kill しない")));
    // 一致した時だけ kill する
    const exited = new Promise((r) => c.once("exit", (_code, sig) => r(sig)));
    assert.equal(await killWorkerGroup(c.pid!, started, 2000), "gone");
    assert.equal(await exited, "SIGTERM");
  } finally {
    if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  }
});

test("running: killWorkerGroup は SIGTERM で頭が消えても group の残りが居れば group に SIGKILL を送る", async () => {
  // 頭（SIGTERM で終わる）が、SIGTERM を無視する子を同じ group に起こし、その pid を書く。test が自分で起こす process だけを止める
  const childCode = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const headCode = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(childCode)}], { stdio: "ignore" }); process.stdout.write(String(c.pid) + "\\n"); setInterval(() => {}, 1000)`;
  const head = spawn(process.execPath, ["-e", headCode], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  let sub: number | undefined;
  try {
    sub = await new Promise<number>((res, rej) => {
      let buf = "";
      head.stdout!.on("data", (d: Buffer) => {
        buf += d.toString();
        if (buf.includes("\n")) res(Number(buf.trim()));
      });
      head.once("exit", () => rej(new Error("頭が先に終わった")));
    });
    await new Promise((r) => setTimeout(r, 300));
    const started = processStartTime(head.pid!);
    assert.ok(started !== undefined);
    assert.equal(groupAlive(head.pid!), true);
    const logs: string[] = [];
    const headExit = new Promise((r) => head.once("exit", (_c, sig) => r(sig)));
    assert.equal(await killWorkerGroup(head.pid!, started, 500, (m) => void logs.push(m)), "gone");
    assert.equal(await headExit, "SIGTERM");
    assert.ok(logs.some((l) => l.includes("group が残っているので group に SIGKILL")), logs.join("\n"));
    assert.equal(groupAlive(head.pid!), false, "group の残りも居ない");
    assert.throws(() => process.kill(sub!, 0));
  } finally {
    try {
      process.kill(-head.pid!, "SIGKILL");
    } catch {
      // 既に居ない
    }
  }
});

test("notices: created_at が日時として読めない知らせは、期限切れとして捨てる（log に残す）", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-notices-test-"));
  try {
    const sent: string[] = [];
    const logs: string[] = [];
    const box = await createNoticeBox({ workspace: ws, send: async (to) => void sent.push(to), log: (m) => void logs.push(m) });
    await box.add({ key: "bad", to: "cap-1", worker_id: "w-a", content: "c", created_at: "日時でない" });
    await box.add({ key: "ok", to: "cap-2", worker_id: "w-b", content: "c" });
    await box.sendAll();
    assert.deepEqual(sent, ["cap-2"]);
    assert.equal(box.pending().length, 0);
    assert.ok(logs.some((l) => l.includes("created_at が日時として読めないので、期限切れとして捨てた") && l.includes("w-a")));
    box.close();
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("running: killWorkerGroup は頭が既に居なくても group の残り（前の worker の子）が居れば group に SIGTERM・SIGKILL を送って止め、orphan を返す", async () => {
  // 頭が SIGTERM を無視する子を同じ group に起こし、その pid を書いてから自分で終わる。test が自分で起こす process だけを止める
  const childCode = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const headCode = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(childCode)}], { stdio: "ignore", detached: false }); c.unref(); process.stdout.write(String(c.pid) + "\\n"); setTimeout(() => process.exit(0), 300)`;
  // 子は server が worker に付ける印を環境に持つ（頭から受け継ぐ）
  const head = spawn(process.execPath, ["-e", headCode], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, [WORKER_MARK_ENV]: "w-orphan-test" } });
  const pgid = head.pid!;
  try {
    const started = processStartTime(pgid);
    assert.ok(started !== undefined);
    const sub = await new Promise<number>((res, rej) => {
      let buf = "";
      head.stdout!.on("data", (d: Buffer) => {
        buf += d.toString();
        if (buf.includes("\n")) res(Number(buf.trim()));
      });
      head.once("exit", () => rej(new Error("頭が子の pid を書く前に終わった")));
    });
    await new Promise((r) => head.once("exit", r));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(processAlive(pgid, started), false, "頭は居ない");
    assert.equal(orphanGroupAlive(pgid), true, "group の残りは居る");
    if (process.platform !== "linux") {
      // 確かめる手段が無い所では止めない
      assert.equal(await killWorkerGroup(pgid, started, 300, () => {}, undefined, undefined, { workerId: "w-orphan-test" }), "orphan_unverified");
      return;
    }
    assert.equal(orphanGroupVerified(pgid, started, "w-orphan-test"), true);
    // 印の worker の id が違えば・worker の id が無ければ止めない
    assert.equal(await killWorkerGroup(pgid, started, 300, () => {}, undefined, undefined, { workerId: "w-other" }), "orphan_unverified");
    assert.equal(await killWorkerGroup(pgid, started, 300), "orphan_unverified");
    assert.doesNotThrow(() => process.kill(sub, 0), "確かめられない時は止めていない");
    const logs: string[] = [];
    assert.equal(await killWorkerGroup(pgid, started, 300, (m) => void logs.push(m), undefined, undefined, { workerId: "w-orphan-test" }), "orphan");
    assert.ok(logs.some((l) => l.includes("頭は居ないが group の残りが居るので止める")), logs.join("\n"));
    assert.ok(logs.some((l) => l.includes("group の残りが SIGTERM で終わらないので group に SIGKILL")), logs.join("\n"));
    assert.equal(groupAlive(pgid), false, "group の残りも居ない");
    assert.throws(() => process.kill(sub, 0));
    assert.equal(orphanGroupAlive(pgid), false);
    // 頭も group も居なければ gone（何も送らない）
    assert.equal(await killWorkerGroup(pgid, started, 100), "gone");
  } finally {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      // 既に居ない
    }
  }
});

test("running: killWorkerGroup は SIGKILL の直前にもう一度見て、頭も group も居なければ SIGKILL を送らない", async () => {
  // group の頭でない process（detached でない）を頭の代わりにする。SIGTERM を送った（差し替えの kill）後は起動時刻が変わった（居ない）と見せる
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(groupAlive(c.pid!), false, "この pid の group は無い");
    let termed = false;
    const sent: Array<[number, string]> = [];
    const kill = (pid: number, sig: NodeJS.Signals): void => {
      sent.push([pid, sig]);
      if (sig === "SIGTERM") termed = true;
    };
    // graceMs=0 なので待ちの loop を通らず、SIGTERM の直後に SIGKILL の前の確かめに来る
    const r = await killWorkerGroup(c.pid!, "S", 0, () => {}, () => (termed ? "other" : "S"), kill);
    assert.equal(r, "gone");
    assert.ok(sent.length > 0 && sent.every(([, sig]) => sig === "SIGTERM"), `SIGKILL を送らない: ${JSON.stringify(sent)}`);
  } finally {
    c.kill("SIGKILL");
  }
});

/** test の /proc の代わり。procs: pid → [pgrp, starttime, environ の印の値（無ければ undefined）]。 */
function fakeProc(procs: Record<number, [number, number, string | undefined]>, o: { platform?: NodeJS.Platform; boot?: string } = {}): ProcReader {
  return {
    platform: o.platform ?? "linux",
    bootId: () => o.boot ?? "B1",
    pids: () => Object.keys(procs).map(Number),
    // comm に空白と括弧を含めて、最後の ")" から数える所も見る
    stat: (pid) => {
      const p = procs[pid];
      return p === undefined ? undefined : `${pid} (a b) c) S 1 ${p[0]} ${Array(16).fill("0").join(" ")} ${p[1]} 0 0`;
    },
    environ: (pid) => {
      const v = procs[pid]?.[2];
      return v === undefined ? "PATH=/bin\0" : `PATH=/bin\0${WORKER_MARK_ENV}=${v}\0`;
    },
  };
}

test("running: orphanGroupVerified は全部の条件を満たす時だけ true（Linux・pid_started が在る・boot id が同じ・group の全員が記録の starttime 以上・印が在る）", () => {
  const ok = fakeProc({ 500: [100, 1000, "w-a"], 501: [100, 1200, undefined], 600: [600, 10, undefined] });
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", ok), true);
  // macOS など
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", fakeProc({ 500: [100, 1000, "w-a"] }, { platform: "darwin" })), false);
  // 記録に pid_started が無い・worker の id が無い・形が違う
  assert.equal(orphanGroupVerified(100, undefined, "w-a", ok), false);
  assert.equal(orphanGroupVerified(100, "B1:1000", undefined, ok), false);
  assert.equal(orphanGroupVerified(100, "Thu Dec 10 00:00:00 2026", "w-a", ok), false);
  // boot id が違う（reboot の後の記録）
  assert.equal(orphanGroupVerified(100, "B0:1000", "w-a", ok), false);
  // group の中に記録より古い process が居る
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", fakeProc({ 500: [100, 1000, "w-a"], 502: [100, 999, undefined] })), false);
  // 印が無い・別の worker の印
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", fakeProc({ 500: [100, 1000, undefined], 501: [100, 1200, undefined] })), false);
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", fakeProc({ 500: [100, 1000, "w-b"] })), false);
  // group に誰も居ない・/proc が読めない
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", fakeProc({ 600: [600, 2000, "w-a"] })), false);
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", { ...ok, pids: () => undefined }), false);
  assert.equal(orphanGroupVerified(100, "B1:1000", "w-a", { ...ok, bootId: () => undefined }), false);
});

test("running: killWorkerGroup の頭の居ない group の道は、確かめられなければ signal を送らず orphan_unverified を返す", async () => {
  const sent: Array<[number, string]> = [];
  const kill = (pid: number, sig: NodeJS.Signals): void => void sent.push([pid, sig]);
  const noPid = 2_147_483_646;
  const r = await killWorkerGroup(noPid, "B1:1000", 0, () => {}, () => undefined, kill, { workerId: "w-a", orphanAlive: () => true, verify: () => false, groupAlive: () => true });
  assert.equal(r, "orphan_unverified");
  assert.deepEqual(sent, []);
  // 確かめる関数には記録の pid・起動時刻・worker の id が渡る
  const seen: unknown[] = [];
  await killWorkerGroup(noPid, "B1:1000", 0, () => {}, () => undefined, kill, {
    workerId: "w-a",
    orphanAlive: () => true,
    verify: (...a) => (seen.push(a), false),
  });
  assert.deepEqual(seen, [[noPid, "B1:1000", "w-a"]]);
});

test("running: killWorkerGroup の頭の居ない group の道は、SIGKILL の直前に見直し、確かめられなくなっていれば SIGKILL を送らない", async () => {
  const noPid = 2_147_483_646;
  const sent: Array<[number, string]> = [];
  const kill = (pid: number, sig: NodeJS.Signals): void => void sent.push([pid, sig]);
  let checks = 0;
  // 1 回目（止める前）は確かめが通り、2 回目（SIGKILL の直前）は通らない
  const r = await killWorkerGroup(noPid, "B1:1000", 0, () => {}, () => undefined, kill, { workerId: "w-a", orphanAlive: () => true, verify: () => ++checks === 1, groupAlive: () => true });
  assert.equal(r, "stuck");
  assert.equal(checks, 2);
  assert.deepEqual(sent, [[-noPid, "SIGTERM"]]);
  // SIGKILL の直前に group が居なければ送らない
  sent.length = 0;
  let alive = true;
  const kill2 = (pid: number, sig: NodeJS.Signals): void => {
    sent.push([pid, sig]);
    alive = false;
  };
  assert.equal(await killWorkerGroup(noPid, "B1:1000", 0, () => {}, () => undefined, kill2, { workerId: "w-a", orphanAlive: () => true, verify: () => true, groupAlive: () => alive }), "orphan");
  assert.deepEqual(sent, [[-noPid, "SIGTERM"]]);
  // 確かめが通り続け、group が居続ければ SIGKILL を送る
  sent.length = 0;
  let killed = false;
  const kill3 = (pid: number, sig: NodeJS.Signals): void => {
    sent.push([pid, sig]);
    if (sig === "SIGKILL") killed = true;
  };
  assert.equal(await killWorkerGroup(noPid, "B1:1000", 0, () => {}, () => undefined, kill3, { workerId: "w-a", orphanAlive: () => true, verify: () => true, groupAlive: () => !killed }), "orphan");
  assert.deepEqual(sent, [[-noPid, "SIGTERM"], [-noPid, "SIGKILL"]]);
});
