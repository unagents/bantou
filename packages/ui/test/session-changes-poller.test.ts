import assert from "node:assert/strict";
import { test } from "node:test";
import { createSessionChangesPoller, SESSION_CHANGES_REFRESH_MS, type SessionChangesState } from "../composables/sessionChangesPoller";

type Change = { name: string };

/** A poller with fake timers, a switchable visibility and fetches the test answers by hand. */
function harness() {
  const states: SessionChangesState<Change>[] = [];
  const pending: { session: string; resolve: (c: Change[]) => void; reject: (e: unknown) => void }[] = [];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let nextTimer = 0;
  let visible = true;
  const poller = createSessionChangesPoller<Change>({
    fetch: (session) => new Promise((resolve, reject) => pending.push({ session, resolve, reject })),
    setState: (s) => states.push(s),
    isVisible: () => visible,
    setTimer: (run, ms) => { timers.set(++nextTimer, { run, ms }); return nextTimer; },
    clearTimer: (h) => { timers.delete(h as number); },
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    poller, states, pending, timers,
    last: () => states.at(-1),
    setVisible: (v: boolean) => { visible = v; poller.visibilityChanged(); },
    async answer(changes: Change[]) { pending.shift()!.resolve(changes); await flush(); },
    async fail(error: string) { pending.shift()!.reject(new Error(error)); await flush(); },
    /** Runs the one armed timer (the 15 s refresh). */
    tick() {
      assert.equal(timers.size, 1, "exactly one refresh is armed");
      const [id, t] = [...timers][0]!;
      assert.equal(t.ms, SESSION_CHANGES_REFRESH_MS);
      timers.delete(id);
      t.run();
    },
  };
}

test("the refresh interval is 15 seconds", () => {
  assert.equal(SESSION_CHANGES_REFRESH_MS, 15_000);
});

test("fetches again every 15 s without going back to loading", async () => {
  const h = harness();
  h.poller.select("s");
  assert.deepEqual(h.states, [{ status: "loading" }]);
  await h.answer([{ name: "a" }]);
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }] });
  h.tick();
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0]!.session, "s");
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }] }, "the list stays while refreshing");
  await h.answer([{ name: "a" }, { name: "b" }]);
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }, { name: "b" }] });
  assert.equal(h.states.filter((s) => s.status === "loading").length, 1);
  h.tick();
  assert.equal(h.pending.length, 1);
});

test("does not fetch while the window is hidden, and fetches at once when it is visible again", async () => {
  const h = harness();
  h.poller.select("s");
  await h.answer([{ name: "a" }]);
  h.setVisible(false);
  assert.equal(h.timers.size, 0, "hidden: no refresh is armed");
  assert.equal(h.pending.length, 0);
  h.setVisible(true);
  assert.equal(h.pending.length, 1, "visible again: one fetch right away");
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }] });
  await h.answer([{ name: "b" }]);
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "b" }] });
  assert.equal(h.timers.size, 1);
});

test("a refresh armed before the window hid does not fetch", async () => {
  const h = harness();
  h.poller.select("s");
  await h.answer([]);
  const [, t] = [...h.timers][0]!;
  h.setVisible(false);
  t!.run();
  assert.equal(h.pending.length, 0);
});

test("a failed refresh keeps the last list; the next success replaces it", async () => {
  const h = harness();
  h.poller.select("s");
  await h.answer([{ name: "a" }]);
  h.tick();
  await h.fail("openspec down");
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }] });
  h.tick();
  await h.answer([{ name: "c" }]);
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "c" }] });
});

test("the first fetch of a selection still shows its error", async () => {
  const h = harness();
  h.poller.select("s");
  await h.fail("openspec down");
  assert.equal(h.last()?.status, "error");
});

test("a refresh answer of the previous session is dropped after selecting another one", async () => {
  const h = harness();
  h.poller.select("first");
  await h.answer([{ name: "first-change" }]);
  h.tick();
  const stale = h.pending.shift()!;
  h.poller.select("second");
  assert.deepEqual(h.last(), { status: "loading" });
  await h.answer([{ name: "second-change" }]);
  stale.resolve([{ name: "stale" }]);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "second-change" }] });
  assert.equal(h.timers.size, 1);
});

test("no session: idle and no refresh", () => {
  const h = harness();
  h.poller.select(undefined);
  assert.deepEqual(h.states, [{ status: "idle" }]);
  assert.equal(h.timers.size, 0);
  h.setVisible(true);
  assert.equal(h.pending.length, 0);
});

test("dispose stops the refresh and drops answers in flight", async () => {
  const h = harness();
  h.poller.select("s");
  h.poller.dispose();
  await h.answer([{ name: "a" }]);
  assert.deepEqual(h.states, [{ status: "loading" }]);
  assert.equal(h.timers.size, 0);
});

test("refreshNow fetches at once, without waiting for the 15 s timer, and re-arms it", async () => {
  const h = harness();
  h.poller.select("s");
  await h.answer([{ name: "a" }]);
  assert.equal(h.timers.size, 1);
  h.poller.refreshNow();
  assert.equal(h.pending.length, 1, "fetched without a tick");
  assert.equal(h.pending[0]!.session, "s");
  assert.equal(h.timers.size, 0, "the old timer is dropped while fetching");
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }] }, "the list stays while fetching");
  await h.answer([]);
  assert.deepEqual(h.last(), { status: "ready", changes: [] });
  assert.equal(h.timers.size, 1, "the 15 s refresh is armed again");
});

test("refreshNow drops the answer of a fetch that was on its way (the old generation)", async () => {
  const h = harness();
  h.poller.select("s");
  await h.answer([{ name: "a" }]);
  h.tick();
  h.poller.refreshNow();
  assert.equal(h.pending.length, 2);
  // the older fetch answers last, with the list from before the deletion
  h.pending[1]!.resolve([{ name: "b" }]);
  await new Promise((r) => setTimeout(r, 0));
  h.pending[0]!.resolve([{ name: "a" }, { name: "deleted" }]);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "b" }] });
});

test("a failed refreshNow keeps the last list", async () => {
  const h = harness();
  h.poller.select("s");
  await h.answer([{ name: "a" }]);
  h.poller.refreshNow();
  const before = h.states.length;
  await h.fail("down");
  assert.equal(h.states.length, before, "nothing was set: the list stays");
  assert.deepEqual(h.last(), { status: "ready", changes: [{ name: "a" }] });
  assert.equal(h.timers.size, 1);
});

test("refreshNow also fetches while the window is hidden (the user just acted), and does nothing without a session", async () => {
  const h = harness();
  h.poller.refreshNow();
  assert.equal(h.pending.length, 0);
  h.poller.select("s");
  await h.answer([{ name: "a" }]);
  h.setVisible(false);
  h.poller.refreshNow();
  assert.equal(h.pending.length, 1);
});

test("refreshNow during the first load keeps showing the error if that fails too", async () => {
  const h = harness();
  h.poller.select("s");
  h.poller.refreshNow();
  assert.equal(h.pending.length, 2);
  h.pending[0]!.resolve([{ name: "stale" }]);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.last(), { status: "loading" }, "the dropped first answer is not shown");
  h.pending[1]!.reject(new Error("down"));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.last()?.status, "error");
});
