import { test } from "node:test";
import assert from "node:assert/strict";
import { createDescendants, listProcRows, parseProcRows, type ProcRow } from "../../../src/plugins/jai/descendants.ts";

const row = (pid: number, ppid: number, pgid = pid, started = `T${pid}`): ProcRow => ({ pid, ppid, pgid, started });
const until = async (f: () => boolean) => { const end = Date.now() + 3000; while (!f()) { assert.ok(Date.now() < end, "timeout"); await new Promise((r) => setTimeout(r, 2)); } };
function rig(rows: ProcRow[]) {
  const sent: [number, string][] = [];
  const state = { rows };
  const d = createDescendants({ root: 100, list: async () => state.rows, kill: (pid, s) => void sent.push([pid, s]), killGraceMs: 5 });
  return { d, sent, state };
}

test("道具が動いている間だけ、実行子の子孫（孫を含む）を控える。ほかの process は入れない", async () => {
  const r = rig([row(100, 1), row(200, 100), row(201, 200, 200), row(300, 1), row(301, 300)]);
  assert.deepEqual(r.d.pids(), []);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length > 0);
  assert.deepEqual(r.d.pids().sort(), [200, 201]);
  r.d.toolFinished("t");
  await r.d.stop(false);
  assert.deepEqual(r.sent, []);
});

test("落ちた時: group の先頭は group ごと、先頭でない物は 1 本だけに SIGTERM → 残れば SIGKILL", async () => {
  const r = rig([row(100, 1), row(200, 100), row(210, 100, 100)]);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length === 2);
  r.state.rows = [row(200, 1), row(210, 1, 100)]; // 実行子が消え、子は 1 に付け替わる
  assert.equal(await r.d.stop(true), 2);
  assert.deepEqual(r.sent, [[-200, "SIGTERM"], [210, "SIGTERM"]]);
  await until(() => r.sent.length === 4);
  assert.deepEqual(r.sent.slice(2), [[-200, "SIGKILL"], [210, "SIGKILL"]]);
});

test("落ちた時: 始まりの時刻の違う物（pid の使い回し）と、済んだ物には送らない。控えた物が後から起こした子には送る", async () => {
  const r = rig([row(100, 1), row(200, 100), row(220, 100), row(230, 100)]);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length === 3);
  r.state.rows = [row(200, 1, 200, "別の時刻"), row(230, 1), row(231, 230)];
  assert.equal(await r.d.stop(true), 2);
  assert.deepEqual(r.sent.filter(([, s]) => s === "SIGTERM"), [[-230, "SIGTERM"], [-231, "SIGTERM"]]);
});

test("落ちた時に流れている最中の一覧も使う（落ちる前に取り始めた物には、親子のつながりが在る）", async () => {
  const sent: [number, string][] = [];
  let first!: (r: ProcRow[]) => void;
  let calls = 0;
  const d = createDescendants({ root: 100, list: () => (++calls === 1 ? new Promise((r) => (first = r)) : Promise.resolve([row(200, 1)])), kill: (pid, s) => void sent.push([pid, s]) });
  d.toolStarted("t");
  await until(() => calls === 1);
  const stopped = d.stop(true);
  first([row(100, 1), row(200, 100)]);
  assert.equal(await stopped, 1);
  assert.deepEqual(sent, [[-200, "SIGTERM"]]);
});

test("一覧を取れない host では何もしない。止めた後は控えない", async () => {
  const sent: unknown[] = [];
  const d = createDescendants({ root: 100, list: async () => null, kill: (...a) => void sent.push(a) });
  d.toolStarted("t");
  assert.equal(await d.stop(true), 0);
  d.toolStarted("u");
  assert.deepEqual([d.pids(), sent], [[], []]);
});

test("本物の ps: 自分が一覧に在り、argv・env を含まない 4 列だけ", async () => {
  const me = (await listProcRows())?.find((p) => p.pid === process.pid);
  assert.ok(me);
  assert.equal(me.ppid, process.ppid);
  assert.equal(me.started.includes("node"), false);
  assert.deepEqual(parseProcRows("  12   1  12 Sun Dec 20 21:00:00 2026\nbroken\n"), [{ pid: 12, ppid: 1, pgid: 12, started: "Sun Dec 20 21:00:00 2026" }]);
});

// ---- Linux（procps）と、列の違う host ----
test("Linux の procps の列（lstart は日が空白詰め）を読める", () => {
  const rows = parseProcRows("    1     0     1 Sun Dec  6 09:01:02 2026\n 4242  4200  4242 Sun Dec 20 14:37:51 2026\n");
  assert.deepEqual(rows, [
    { pid: 1, ppid: 0, pgid: 1, started: "Sun Dec  6 09:01:02 2026" },
    { pid: 4242, ppid: 4200, pgid: 4242, started: "Sun Dec 20 14:37:51 2026" },
  ]);
});

test("この host の ps が列を返せるなら、自分の process が自分の親子で見つかる。返せない host では null（追えないと分かる形）", async () => {
  const rows = await listProcRows();
  if (rows === null) return; // ps の列が違う host: 追えないだけで落ちない（下の test で形を確かめる）
  const me = rows.find((r) => r.pid === process.pid);
  assert.ok(me, "自分の行");
  assert.equal(me.ppid, process.ppid);
  assert.ok(me.started.length > 0);
});

test("実際に孫を起こし、控えて、落ちた時に止める（Linux・macOS 共通の ps で）", async () => {
  const { spawn, execFileSync } = await import("node:child_process");
  const probe = await listProcRows();
  if (probe === null) return;
  // 実行子の役: 別の session・group の sleep を起こし、その pid を書いて待つ（SDK が道具の command を別の group で起こすのと同じ形）。
  // 別の group は node の detached（setsid(2)）で作る。setsid の command は macOS に無いので使わない。
  const code = `const c = require("node:child_process").spawn("sleep", ["30"], { detached: true, stdio: "ignore" }); process.stdout.write(c.pid + "\\n"); setInterval(() => {}, 1000);`;
  const root = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"], detached: true });
  let grandchild = 0;
  /** 居るか。親の無くなった孫が刈り取られる前の zombie（ps の stat が Z）は居ない物とする。 */
  const alive = (pid: number) => {
    try { process.kill(pid, 0); } catch { return false; }
    try { return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" } }).trim().startsWith("Z"); } catch { return false; }
  };
  const d = createDescendants({ root: root.pid!, killGraceMs: 50 });
  try {
    grandchild = await new Promise<number>((res, rej) => {
      let out = "";
      root.stdout!.on("data", (b: Buffer) => { out += b.toString(); const m = /^(\d+)\n/.exec(out); if (m) res(Number(m[1])); });
      root.once("exit", () => rej(new Error("実行子の役が孫を起こす前に終わった")));
    });
    // 前提: 孫は実行子と別の group の先頭（group への signal が実行子の group に届かない形）
    const g = (await listProcRows())?.find((r) => r.pid === grandchild);
    assert.ok(g, "孫が ps に出ない");
    assert.equal(g.pgid, grandchild);
    assert.notEqual(g.pgid, root.pid);
    d.toolStarted("t");
    await until(() => d.pids().includes(grandchild));
    process.kill(root.pid!, "SIGKILL");
    await new Promise((r) => root.once("exit", r));
    const n = await d.stop(true);
    assert.ok(n >= 1);
    const end = Date.now() + 3000; while (alive(grandchild) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.equal(alive(grandchild), false, "落ちた時に孫を止めていない");
  } finally {
    await d.stop(true);
    try { process.kill(-root.pid!, "SIGKILL"); } catch { /* 済み */ }
    if (grandchild > 1) try { process.kill(-grandchild, "SIGKILL"); } catch { /* 済み */ }
  }
});

test("ps が使えない（busybox 等で列が違い失敗する・無い）host では null を返し、落ちない", async () => {
  assert.equal(await listProcRows("/nonexistent/ps"), null);
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "ps-"));
  try {
    const fake = join(dir, "ps");
    writeFileSync(fake, "#!/bin/sh\necho 'ps: unrecognized option: lstart' >&2\nexit 1\n");
    chmodSync(fake, 0o755);
    assert.equal(await listProcRows(fake), null);
    const d = createDescendants({ root: 1, list: () => listProcRows(fake) });
    d.toolStarted("t");
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(d.pids(), []);
    assert.equal(await d.stop(true), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("守り: pid 1 と自分自身には、group にも単独にも signal を送らない（数にも入れない）", async () => {
  const r = rig([row(100, 1), row(1, 100), row(process.pid, 100), row(200, 100)]);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length === 3);
  assert.equal(await r.d.stop(true), 1);
  await new Promise((res) => setTimeout(res, 40)); // SIGKILL の分も出し切る
  assert.ok(r.sent.length >= 1);
  for (const [pid] of r.sent) assert.ok(![1, -1, process.pid, -process.pid, 0].includes(pid), `送ってはいけない pid ${pid}`);
  assert.deepEqual(r.sent.filter(([, s]) => s === "SIGTERM"), [[-200, "SIGTERM"]]);
});

test("猶予の後の SIGKILL の前に再照合する: 猶予の間に pid が使い回された物には SIGKILL を送らない", async () => {
  const r = rig([row(100, 1), row(200, 100), row(210, 100)]);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length === 2);
  r.state.rows = [row(200, 1), row(210, 1)];
  assert.equal(await r.d.stop(true), 2);
  r.state.rows = [row(200, 1, 200, "別の時刻"), row(210, 1, 210, "別の時刻")]; // 猶予の間に、終わって pid が別の process に
  await new Promise((res) => setTimeout(res, 60));
  assert.deepEqual(r.sent.filter(([, s]) => s === "SIGKILL"), []);
});

test("実行子の pid の使い回し: 始まりの時刻が違う root の子は数えない。時刻が合う間・取れない時は今までどおり", async () => {
  const r = rig([row(100, 1, 100, "A"), row(200, 100)]);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length === 1);
  r.d.toolFinished("t");
  // 実行子が死に、同じ pid の別の process が現れて子を持つ
  r.state.rows = [row(100, 1, 100, "B"), row(300, 100)];
  r.d.toolStarted("t2");
  await new Promise((res) => setTimeout(res, 60));
  assert.ok(!r.d.pids().includes(300), "別の process の子を足さない");
  assert.equal(await r.d.stop(true), 0);
  assert.deepEqual(r.sent, []);
});

test("時刻が取れない host（started が空）では、pid だけで見る", async () => {
  const r = rig([row(100, 1, 100, ""), row(200, 100)]);
  r.d.toolStarted("t");
  await until(() => r.d.pids().length === 1);
  assert.deepEqual(r.d.pids(), [200]);
});
