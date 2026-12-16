import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTempRegistry, fileTraceStore, reapStaleTemps, TEMP_PARK_MS, type TempCleanupInfo, type TempProcess, type TempTraceRec } from "../src/temp/temp-registry.js";

function mk(over: { max?: number; spawnFail?: boolean; hang?: boolean; gate?: Promise<void> } = {}) {
  let t = 1000;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const clock = {
    now: () => t,
    setTimer(fn: () => void, ms: number) {
      const x = { at: t + ms, fn, live: true };
      timers.push(x);
      return () => (x.live = false);
    },
  };
  const advance = (ms: number) => {
    t += ms;
    for (const x of timers.filter((x) => x.live && x.at <= t)) {
      x.live = false;
      x.fn();
    }
  };
  const procs: { p: TempProcess; stopped: number; killed: number; exit?: () => void }[] = [];
  const cleaned: TempCleanupInfo[] = [];
  let n = 0;
  const saved: TempTraceRec[][] = [];
  const reg = createTempRegistry({
    clock,
    max: over.max,
    newId: () => `id-${++n}`,
    spawn: async () => {
      if (over.gate) await over.gate;
      if (over.spawnFail) throw new Error("boom");
      const rec = { stopped: 0, killed: 0 } as (typeof procs)[number];
      rec.p = {
        pid: 100 + procs.length,
        stop: () => {
          rec.stopped++;
          return over.hang ? new Promise<void>(() => {}) : Promise.resolve();
        },
        kill: () => void rec.killed++,
        onExit: (cb) => (rec.exit = cb),
      };
      procs.push(rec);
      return rec.p;
    },
    cleanup: (i) => void cleaned.push(i),
    trace: { load: () => [], save: (r) => void saved.push(r) },
  });
  return { reg, advance, procs, cleaned, saved, timers };
}
const flush = () => new Promise((r) => setImmediate(r));

test("状態: starting → active → parked → active → closing → closed。open は 2 回目で同じ物", async () => {
  const m = mk();
  const p = m.reg.open("s");
  assert.equal(m.reg.get("s")?.state, "starting");
  const r = await p;
  assert.ok(r.ok && r.info.state === "active" && r.info.key === "s#temp" && r.info.claudeSessionId === "id-1");
  const r2 = await m.reg.open("s");
  assert.ok(r2.ok && r2.info.claudeSessionId === "id-1");
  assert.equal(m.procs.length, 1);
  m.reg.attach("s#temp");
  m.reg.attach("s#temp");
  assert.equal(m.reg.get("s")?.state, "active");
  m.reg.detach("s#temp");
  assert.equal(m.reg.get("s")?.state, "active");
  m.reg.detach("s#temp");
  assert.equal(m.reg.get("s")?.state, "parked");
  m.reg.attach("s#temp");
  assert.equal(m.reg.get("s")?.state, "active");
  await m.reg.close("s");
  assert.equal(m.reg.get("s"), undefined);
  assert.equal(m.procs[0].stopped, 1);
  assert.deepEqual(m.cleaned.map((c) => c.claudeSessionId), ["id-1"]);
  assert.deepEqual(m.saved.at(-1), []);
});

test("parked は 10 分で閉じる（偽の時計。timer 1 つ）", async () => {
  const m = mk();
  await m.reg.open("s");
  m.reg.attach("s#temp");
  m.reg.detach("s#temp");
  m.advance(TEMP_PARK_MS - 1000);
  await flush();
  assert.equal(m.reg.get("s")?.state, "parked");
  m.advance(31_000);
  await flush();
  await flush();
  assert.equal(m.reg.get("s"), undefined);
  assert.equal(m.cleaned.length, 1);
  assert.equal(m.timers.filter((x) => x.live).length, 0, "全部閉じたら timer は残らない");
});

test("購読が付かない active も 10 分で閉じる（保険）", async () => {
  const m = mk();
  await m.reg.open("s");
  m.advance(TEMP_PARK_MS + 31_000);
  await flush();
  await flush();
  assert.equal(m.reg.get("s"), undefined);
});

test("上限 4: parked の古い物から閉じ、全部 active なら断る", async () => {
  const m = mk();
  for (const s of ["a", "b", "c", "d"]) {
    await m.reg.open(s);
    m.reg.attach(`${s}#temp`);
  }
  const no = await m.reg.open("e");
  assert.ok(!no.ok && /4/.test(no.reason));
  m.advance(10);
  m.reg.detach("c#temp");
  m.advance(10);
  m.reg.detach("b#temp");
  const ok = await m.reg.open("e");
  assert.ok(ok.ok);
  assert.equal(m.reg.get("c"), undefined, "古い parked の c が閉じる");
  assert.ok(m.reg.get("b"));
  assert.equal(m.reg.list().length, 4);
});

test("main の停止・削除・リセッションで一緒に閉じる", async () => {
  for (const why of ["main-stop", "main-delete", "main-resession"] as const) {
    const m = mk();
    await m.reg.open("s");
    await m.reg.closeForMain("s", why);
    assert.equal(m.reg.get("s"), undefined);
    assert.equal(m.procs[0].stopped, 1);
  }
});

test("起動の失敗: 日本語の理由・残らない・再 open できる", async () => {
  const m = mk({ spawnFail: true });
  const r = await m.reg.open("s");
  assert.ok(!r.ok && r.reason.includes("起動できませんでした") && r.startFailed === true);
  await flush();
  assert.equal(m.reg.get("s"), undefined);
  assert.equal(m.cleaned.length, 1);
});

test("閉じている途中の open は、閉じ終わってから新しい物を開く", async () => {
  const m = mk();
  await m.reg.open("s");
  const c = m.reg.close("s");
  const o = m.reg.open("s");
  await c;
  const r = await o;
  assert.ok(r.ok && r.info.claudeSessionId === "id-2");
  assert.equal(m.procs.length, 2);
});

test("止まらない時は打ち切り（kill）して閉じる。process の自然終了でも閉じる", async () => {
  const m = mk({ hang: true });
  await m.reg.open("s");
  const c = m.reg.close("s");
  await flush();
  assert.equal(m.reg.get("s")?.state, "closing");
  m.advance(16_000);
  await c;
  assert.equal(m.procs[0].killed, 1);
  assert.equal(m.reg.get("s"), undefined);
  const m2 = mk();
  await m2.reg.open("t");
  m2.procs[0].exit?.();
  await flush();
  await flush();
  assert.equal(m2.reg.get("t"), undefined);
  assert.equal(m2.cleaned.length, 1);
});

test("起動の途中で閉じられたら、起きた process を止める", async () => {
  const m = mk();
  const o = m.reg.open("s");
  await m.reg.close("s");
  const r = await o;
  assert.ok(!r.ok);
  assert.equal(m.procs[0].stopped, 1);
});

test("掃除の手がかり: 記録に在り、引数と起動時刻が合う物だけ止める（pid の使い回しで止めない）", async () => {
  const recs: TempTraceRec[] = [
    { key: "a#temp", session: "a", claudeSessionId: "ida", pid: 10, startTime: "T1" },
    { key: "b#temp", session: "b", claudeSessionId: "idb", pid: 11, startTime: "T1" },
    { key: "c#temp", session: "c", claudeSessionId: "idc", pid: 12, startTime: "T1" },
    { key: "d#temp", session: "d", claudeSessionId: "idd", pid: 13 },
  ];
  const sigs: string[] = [];
  const cleaned: string[] = [];
  let saved: TempTraceRec[] | undefined;
  const procs: Record<number, { args: string[]; startTime?: string }> = {
    10: { args: ["claude", "--session-id", "ida"], startTime: "T1" }, // 本物
    11: { args: ["vim", "x"], startTime: "T9" }, // 使い回し（別 process）
    12: { args: ["claude", "--session-id", "idc"], startTime: "T2" }, // 引数は同じだが起動時刻が違う
    // 13 は居ない
  };
  const timers: (() => void)[] = [];
  const r = await reapStaleTemps({
    trace: { load: () => recs, save: (x) => (saved = x) },
    inspect: (pid) => procs[pid],
    signal: (pid, s) => void sigs.push(`${pid}:${s}`),
    cleanup: (i) => void cleaned.push(i.session),
    clock: { now: () => 0, setTimer: (fn) => (timers.push(fn), () => {}) },
  });
  assert.deepEqual(sigs, ["10:SIGTERM"]);
  assert.deepEqual(r, { killed: 1, skipped: 2 });
  assert.deepEqual(cleaned, ["a", "b", "c", "d"]);
  assert.deepEqual(saved, []);
  timers[0]();
  assert.deepEqual(sigs, ["10:SIGTERM", "10:SIGKILL"], "猶予の後も合えば KILL");
});

test("fileTraceStore: 600 で書き、壊れた file・不正な行は読まない", () => {
  const d = mkdtempSync(join(tmpdir(), "tt-"));
  try {
    const s = fileTraceStore(join(d, "sub", "t.json"));
    assert.deepEqual(s.load(), []);
    s.save([{ key: "a#temp", session: "a", claudeSessionId: "x", pid: 5 }]);
    assert.equal(statSync(join(d, "sub", "t.json")).mode & 0o777, 0o600);
    assert.equal(s.load().length, 1);
    s.save([{ key: "a#temp", session: "a", claudeSessionId: "x", pid: 1 }, { key: "zz", session: "zz", claudeSessionId: "x", pid: 5 }]);
    assert.equal(s.load().length, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("開く途中で閉じても、起動が終わってから process を止め、後片付けをする。その間も上限に数える", async () => {
  let release!: () => void;
  const m = mk({ max: 1, gate: new Promise<void>((r) => (release = r)) });
  const p = m.reg.open("s");
  const c = m.reg.close("s");
  await flush();
  assert.equal(m.cleaned.length, 0); // 起動が終わるまで待つ
  assert.equal(m.reg.list().length, 1); // 表に残る（上限に数える）
  const other = await m.reg.open("t");
  assert.equal(other.ok, false);
  release();
  await c;
  assert.equal((await p).ok, false);
  assert.equal(m.procs[0].stopped, 1);
  assert.ok(m.cleaned.some((x) => x.session === "s"));
  assert.equal(m.reg.get("s"), undefined);
});

test("開く途中に画面がつながっていたら、開き終わっても期限は付かない。つながっていなければ付く", async () => {
  let release!: () => void;
  const m = mk({ gate: new Promise<void>((r) => (release = r)) });
  const p = m.reg.open("s");
  m.reg.attach(m.reg.get("s")!.key);
  release();
  const r = await p;
  assert.equal(r.ok && r.info.parkedUntil, undefined);
  const m2 = mk();
  const r2 = await m2.reg.open("s");
  assert.ok(r2.ok && r2.info.parkedUntil !== undefined);
});
