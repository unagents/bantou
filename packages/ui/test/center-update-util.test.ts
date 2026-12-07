import assert from "node:assert/strict";
import { test } from "node:test";
import { canConfirm, checkedText, confirmKey, newlyWorking, shortTime, controlsOf, isCenterUpdateUnsupported, outcomeOf, stepLabel, WORKING_LABELS } from "../api/center-update-util";
import { GraphqlError } from "../api/graphql-client";
import type { CenterUpdate } from "../types";

const base: CenterUpdate = { currentVersion: "0.1.78", appVersion: "0.1.78", latestVersion: null, checkedAt: null, state: "idle", step: null, message: null, canUpdate: true, canUpdateReason: null, host: "h", workingSessions: [], available: false, resultAt: null };

test("before a check: unchecked, check pressable, update not", () => {
  assert.equal(checkedText(base), "未確認");
  const c = controlsOf(base, false);
  assert.equal(c.canCheck, true);
  assert.equal(c.canUpdate, false);
});

test("available: update pressable with the version in the label", () => {
  const c = controlsOf({ ...base, state: "available", available: true, latestVersion: "0.1.79" }, false);
  assert.equal(c.canUpdate, true);
  assert.equal(c.updateLabel, "0.1.79 に更新");
});

test("latest (idle with a version): update not pressable", () => {
  assert.equal(controlsOf({ ...base, latestVersion: "0.1.78", checkedAt: "2026-12-01T00:00:00Z" }, false).canUpdate, false);
});

test("canUpdate false blocks both buttons", () => {
  const c = controlsOf({ ...base, state: "available", available: true, latestVersion: "0.1.79", canUpdate: false }, false);
  assert.deepEqual([c.canCheck, c.canUpdate], [false, false]);
});

test("busy or updating blocks both", () => {
  const a = { ...base, state: "available" as const, available: true, latestVersion: "0.1.79" };
  assert.equal(controlsOf(a, true).canUpdate, false);
  assert.equal(controlsOf({ ...a, state: "updating" }, false).canCheck, false);
});

test("step labels are Japanese; an unknown step is shown as is", () => {
  assert.equal(stepLabel("downloading"), "取得中");
  assert.equal(stepLabel("stopping"), "center を停止中");
  assert.equal(stepLabel("rolling_back"), "前の版に戻しています");
  assert.equal(stepLabel("zzz"), "zzz");
  assert.equal(stepLabel(null), "更新中");
});

test("working session labels", () => {
  assert.deepEqual(Object.values(WORKING_LABELS), ["作業中", "入力待ち", "状態不明", "remote の指示が未完了"]);
});

test("confirm needs the checkbox only when sessions are working", () => {
  assert.equal(canConfirm(0, false, false), true);
  assert.equal(canConfirm(2, false, false), false);
  assert.equal(canConfirm(2, true, false), true);
  assert.equal(canConfirm(0, true, true), false);
});

test("outcomes: success, failed (still running), rolled back, rollback failed", () => {
  assert.equal(outcomeOf(base), null);
  assert.equal(outcomeOf({ ...base, state: "succeeded", currentVersion: "0.1.79" })?.text, "0.1.79 に更新しました"); // no time known
  const f = (step: string | null) => outcomeOf({ ...base, state: "failed", step, message: "boom" });
  assert.equal(f("failed")?.kind, "failed");
  assert.equal(f("rolled_back")?.kind, "rolled_back");
  assert.equal(f("rollback_failed")?.kind, "rollback_failed");
  assert.match(f("failed")!.text, /動いたまま/);
});

test("an older center is told by a validation error only", () => {
  assert.equal(isCenterUpdateUnsupported(new GraphqlError("x", "GRAPHQL_VALIDATION_FAILED")), true);
  assert.equal(isCenterUpdateUnsupported(new Error('Cannot query field "centerUpdate" on type "Query".')), true);
  assert.equal(isCenterUpdateUnsupported(new GraphqlError("つながらない: x")), false);
  assert.equal(isCenterUpdateUnsupported(new GraphqlError("down", "OPERATION_FAILED")), false);
});

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).toISOString();

test("a time is short, local, 24-hour: 12/8 3:10; not a date is shown as is; none is null", () => {
  assert.equal(shortTime(at(2026, 12, 8, 3, 10)), "12/8 3:10");
  assert.equal(shortTime(at(2026, 1, 20, 15, 5)), "1/20 15:05");
  assert.equal(shortTime("garbage"), "garbage");
  assert.equal(shortTime(null), null);
});

test("results carry their time", () => {
  const t = at(2026, 12, 8, 3, 10);
  assert.equal(outcomeOf({ ...base, state: "succeeded", currentVersion: "0.1.79", resultAt: t })?.text, "12/8 3:10 に0.1.79 に更新しました");
  assert.match(outcomeOf({ ...base, state: "failed", step: "failed", resultAt: t })!.text, /^12\/8 3:10 に更新に失敗しました/);
  assert.match(outcomeOf({ ...base, state: "failed", step: "rolled_back", resultAt: t })!.text, /^12\/8 3:10 に更新に失敗し、前の版に戻りました/);
  assert.match(outcomeOf({ ...base, state: "failed", step: "rollback_failed", resultAt: t })!.text, /^12\/8 3:10 に更新に失敗し、前の版に戻せませんでした/);
});

test("a failure result beside a newer version: the update button stays", () => {
  const u = { ...base, state: "failed" as const, step: "failed", available: true, latestVersion: "0.1.79", resultAt: at(2026, 12, 8, 3, 10) };
  assert.ok(outcomeOf(u));
  const c = controlsOf(u, false);
  assert.equal(c.showUpdate, true);
  assert.equal(c.canUpdate, true);
  assert.equal(controlsOf({ ...u, available: false }, false).showUpdate, false);
  assert.equal(controlsOf({ ...u, state: "updating" }, false).showUpdate, false);
});

test("the confirm cannot be pressed until the list was read again", () => {
  assert.equal(canConfirm(0, false, false, false), false);
  assert.equal(canConfirm(2, true, false, false), false);
  assert.equal(canConfirm(2, true, false, true), true);
});

test("the confirm's key changes with sessions, version and host (the tick is dropped)", () => {
  const u = { ...base, latestVersion: "0.1.79", workingSessions: [{ name: "a", state: "working" as const }] };
  const k = confirmKey(u);
  assert.equal(confirmKey({ ...u }), k);
  assert.notEqual(confirmKey({ ...u, host: "other" }), k);
  assert.notEqual(confirmKey({ ...u, latestVersion: "0.1.80" }), k);
  assert.notEqual(confirmKey({ ...u, workingSessions: [...u.workingSessions, { name: "b", state: "working" as const }] }), k);
  assert.notEqual(confirmKey({ ...u, workingSessions: [{ name: "a", state: "needs_input" as const }] }), k);
  assert.equal(confirmKey(null), "");
});

test("sessions that grew since the user looked", () => {
  assert.deepEqual(newlyWorking([{ name: "a" }, { name: "b" }], ["a"]), ["b"]);
  assert.deepEqual(newlyWorking([{ name: "a" }], ["a", "gone"]), []);
});
