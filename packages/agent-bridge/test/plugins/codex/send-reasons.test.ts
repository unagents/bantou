/** 送れなかった発言の理由。利用者に出る文は日本語で、1 つの発言に 1 件。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { openRun, settle } from "./helpers/manual-app-server.ts";

const CUT = "warn steer_failed: 中断したので、追加の発言は送りませんでした";

test("追加の発言のすぐ後に中断し、その後で断りが来る: 中断した事を 1 件で知らせる（app-server の英語の文を出さない）", async () => {
  const t = await openRun();
  const p = await t.working();
  void t.h.send({ text: "m1" }); await settle();
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-0").ok(); p.completed("tu-0", undefined, "interrupted"); await stop;
  p.call("steer:m1").refuse(); await settle();
  assert.deepEqual([t.notices(), p.names()], [[CUT], ["start:zero", "steer:m1", "interrupt:tu-0"]]);
  await t.h.close();
});

test("断られて送り直しを待つ間に中断した発言も、知らせは 1 件", async () => {
  const t = await openRun();
  const p = await t.working();
  void t.h.send({ text: "m1" }); void t.h.send({ text: "m2" }); await settle();
  p.completed("tu-0"); p.call("steer:m2").refuse(); await settle(); // m1 の返事を待つ
  assert.deepEqual(t.notices(), []);
  await assert.rejects(t.h.interrupt(), { code: "not_running" }); await settle();
  assert.deepEqual(t.notices(), [CUT]);
  await t.h.close();
});

test("断られて送り直しを待つ間に落ち、起こし直しにも失敗した発言: codex が止まった事を 1 件で知らせる", async () => {
  const t = await openRun({ prepare: (n) => (n === 2 ? "error" : "ok") });
  const p = await t.working();
  void t.h.send({ text: "m1" }); void t.h.send({ text: "m2" }); await settle();
  p.completed("tu-0"); p.call("steer:m2").refuse(); await settle();
  p.crash(); await settle();
  assert.deepEqual(t.notices(), ["warn steer_failed: codex が止まったので、追加の発言は送りませんでした", "error restart_failed: codex の起こし直しに失敗しました（bad config）"]);
});

test("利用者が止めた時は、送り直しを待つ発言の知らせを出さない", async () => {
  const t = await openRun();
  const p = await t.working();
  void t.h.send({ text: "m1" }); void t.h.send({ text: "m2" }); await settle();
  p.completed("tu-0"); p.call("steer:m2").refuse(); await settle();
  await t.h.close(); await settle();
  assert.deepEqual(t.notices(), []);
});

test("出す前に中断で取りやめた発言の断りには、中断の印が付く（host が「動いていない」と分ける為）", async () => {
  const t = await openRun();
  const p = await t.working();
  void t.h.send({ text: "m1" }); await settle(); p.completed("tu-0"); await settle();
  const next = t.h.send({ text: "next" }); await settle();
  await assert.rejects(t.h.interrupt(), { code: "not_running" });
  assert.deepEqual(await next, { accepted: false, code: "provider_error", reason: "中断したので、待っていた発言は送りませんでした", interrupted: true });
  await t.h.close();
});

test("答えが時間内に来ない turn/start・turn/steer の知らせは、理由の文にする（timeout の語をそのまま出さない）", async () => {
  const t = await openRun();
  void t.h.send({ text: "a" }); await settle();
  t.p.call("start:a").timeout(); await settle();
  const p = await t.working("b", "tu-1");
  void t.h.send({ text: "m1" }); await settle(); p.call("steer:m1").timeout(); await settle();
  assert.deepEqual(t.notices(), ["error turn_start_failed: codex の答えが時間内に来ない", "warn steer_failed: codex の答えが時間内に来ない"]);
  await t.h.close();
});

test("終わった run への発言の断りも日本語", async () => {
  const t = await openRun();
  await t.h.close();
  await assert.rejects(t.h.send({ text: "x" }), { code: "run_closed", message: "codex が止まったので送りませんでした" });
});
