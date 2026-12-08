import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { clickSleep, rowSleepBlock, sleepButtonState } from "../composables/sleepButton";
import { sleepBlock } from "../composables/sessionStatus";
import type { Session } from "../types";

const sess = (o: Partial<Session> = {}): Session => ({
  name: "s",
  state: "connected",
  sessionUrl: null,
  source: "session",
  lastError: null,
  path: null,
  contextUsage: null,
  instructions: false,
  activity: "idle",
  activityAt: null,
  background: null,
  remote: null,
  auth: null,
  loginUrl: null,
  loginError: null,
  sleeping: false,
  inputLocked: false,
  ...o,
});
// the row as the board builds it: progress comes from `sessionProgress` (the same judgment as the "作業進行中" mark)
const row = (o: Partial<Session> = {}) => {
  const s = sess(o);
  return { name: s.name, sleepBlock: sleepBlock(s, true) };
};

describe("sleep button: pressable only when the session is not at work", () => {
  test("at work (cap busy / subagent / background run / remote task): disabled, with a reason", () => {
    for (const o of [{ activity: "working" as const }, { background: { subagents: 1, tasks: 0 } }, { background: { subagents: 0, tasks: 1 } }, { remote: { running: 1, waitingReply: 0 } }]) {
      const st = sleepButtonState(row(o));
      assert.equal(st.disabled, true);
      assert.match(st.title, /作業中/);
    }
  });
  test("not at work (idle): enabled", () => {
    assert.equal(sleepButtonState(row({ activity: "idle" })).disabled, false);
  });
  test("it becomes pressable again when the work ends", () => {
    assert.equal(sleepButtonState(row({ activity: "working" })).disabled, true);
    assert.equal(sleepButtonState(row({ activity: "idle" })).disabled, false);
  });
  test("a sleeping session stays disabled", () => {
    assert.equal(sleepButtonState(row({ sleeping: true })).disabled, true);
  });
  test("clicking while at work does not call the handler; clicking when idle does", () => {
    const calls: string[] = [];
    clickSleep(row({ name: "a", activity: "working" }), (n) => calls.push(n));
    assert.equal(calls.length, 0);
    clickSleep(row({ name: "b", activity: "idle" }), (n) => calls.push(n));
    assert.equal(calls.join(), "b");
  });
});

describe("board row wiring: a waiting thread (row activity needs-input) blocks even when the center says idle", () => {
  test("row activity needs-input blocks; other row activities follow the center", () => {
    assert.match(rowSleepBlock(sess({ activity: "idle" }), true, "needs-input") ?? "", /入力待ち/);
    assert.equal(rowSleepBlock(sess({ activity: "idle" }), true, "idle"), null);
    assert.equal(rowSleepBlock(sess({ activity: "idle" }), true, null), null);
    // the center's own needs-input still blocks whatever the row says
    assert.notEqual(rowSleepBlock(sess({ activity: "needs-input" }), true, "idle"), null);
  });
});

describe("unknown state leaves the decision to the center (documented in the design)", () => {
  test("center unreachable / session not listed: not blocked, even for a state that would block", () => {
    assert.equal(sleepBlock(sess({ sleeping: true }), false), null);
    assert.equal(sleepBlock(sess({ state: "stopped" }), false), null);
    assert.equal(sleepBlock(undefined, true), null);
  });
});

test("修正4: while the center holds the input (inputLocked: starting up) the sleep button is disabled with the center's reason", () => {
  const g = row({ inputLocked: true });
  assert.equal(g.sleepBlock, "起動の途中なので、エージェントが動き始めてからもう一度");
  assert.deepEqual(sleepButtonState(g), { disabled: true, title: g.sleepBlock });
  let called = 0;
  clickSleep(g, () => void called++);
  assert.equal(called, 0);
  assert.equal(row({ inputLocked: false }).sleepBlock, null);
});

test("the number of background runs is unknown (backgroundKnown false): the button is pressable; pressing asks first and sleeps (with the acknowledgement) only when the user continues", () => {
  const g = { ...row({ backgroundKnown: false }), backgroundKnown: false };
  assert.equal(sleepButtonState(g).disabled, false);
  const sleeps: unknown[][] = [];
  const sleep = (...a: unknown[]) => void sleeps.push(a);
  // no way to ask: never sleeps
  clickSleep(g, sleep);
  assert.deepEqual(sleeps, []);
  // the user cancels: the confirmation is shown, nothing is sent
  let shown = "";
  clickSleep(g, sleep, (_n, message) => void (shown = message));
  assert.match(shown, /裏の作業が在るか分からない。眠らせると、動いている物は止まる/);
  assert.deepEqual(sleeps, []);
  // the user continues
  clickSleep(g, sleep, (_n, _m, proceed) => proceed());
  assert.deepEqual(sleeps, [["s", true]]);
  // known: no question, no acknowledgement
  sleeps.length = 0;
  clickSleep({ ...row({}), backgroundKnown: true }, sleep, () => assert.fail("asked"));
  assert.deepEqual(sleeps, [["s"]]);
  // work going on / known-busy is still blocked
  assert.equal(sleepButtonState(row({ backgroundKnown: false, background: { subagents: 1, tasks: 0 } })).disabled, true);
});
