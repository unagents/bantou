import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { capActivity, UNKNOWN_ACTIVITY_GRACE_MS } from "../composables/sessionStatus";
import type { Session } from "../types";

const sess = (o: Partial<Session> = {}): Session => ({
  name: "s", state: "connected", sessionUrl: null, source: "session", lastError: null, path: null, contextUsage: null,
  instructions: false, activity: "unknown", activityAt: null, background: null, remote: null, auth: null, loginUrl: null,
  loginError: null, sleeping: false, inputLocked: false, ...o,
});
const after = UNKNOWN_ACTIVITY_GRACE_MS;

describe("capActivity: the cap's state cannot be read", () => {
  test("a connected session whose activity is unknown shows unknown after the grace time", () => {
    assert.equal(UNKNOWN_ACTIVITY_GRACE_MS, 5000);
    assert.equal(capActivity(sess(), true, after), "unknown");
    assert.equal(capActivity(sess(), true, after + 60_000), "unknown");
  });
  test("nothing within the grace time right after connecting (no flicker)", () => {
    assert.equal(capActivity(sess(), true, 0), null);
    assert.equal(capActivity(sess(), true, after - 1), null);
    assert.equal(capActivity(sess(), true), null);
  });
  test("an older center without the activity field shows nothing", () => {
    assert.equal(capActivity(sess({ activity: null }), true, after), null);
  });
  test("starting / sleeping / stopped / error show nothing", () => {
    assert.equal(capActivity(sess({ state: "starting" }), true, after), null);
    assert.equal(capActivity(sess({ sleeping: true }), true, after), null);
    assert.equal(capActivity(sess({ state: "stopped", sleeping: true }), true, after), null);
    assert.equal(capActivity(sess({ state: "stopped" }), true, after), null);
    assert.equal(capActivity(sess({ state: "error" }), true, after), null);
    assert.equal(capActivity(sess(), false, after), null);
  });
  test("known states are not changed by the elapsed time", () => {
    assert.equal(capActivity(sess({ activity: "idle" }), true, 0), "idle");
    assert.equal(capActivity(sess({ activity: "working" }), true, after), "working");
  });
});
