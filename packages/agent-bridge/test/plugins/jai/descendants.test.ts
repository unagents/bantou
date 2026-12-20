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
