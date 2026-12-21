import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createOncePerRun, reportDesktopUpdatedOnce, reportDesktopUpdatedOrThrow } from "../api/desktop-updated-util";

const setup = (current: string, previous: string | null, fail = false) => {
  const calls: Array<[string, string]> = [];
  const saved: string[] = [];
  return {
    calls,
    saved,
    run: () =>
      reportDesktopUpdatedOnce({
        current,
        previous,
        report: async (a, p) => {
          calls.push([a, p]);
          if (fail) throw new Error("down");
        },
        save: (v) => void saved.push(v),
      }),
  };
};

describe("reportDesktopUpdatedOnce", () => {
  test("after an update: reports once, saves", async () => {
    const s = setup("0.2.0", "0.1.0");
    assert.equal(await s.run(), true);
    assert.deepEqual(s.calls, [["0.2.0", "0.1.0"]]);
    assert.deepEqual(s.saved, ["0.2.0"]);
  });
  test("first run: no report, only saves", async () => {
    const s = setup("0.2.0", null);
    assert.equal(await s.run(), false);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.saved, ["0.2.0"]);
  });
  test("same version: no report", async () => {
    const s = setup("0.2.0", "0.2.0");
    assert.equal(await s.run(), false);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.saved, []);
  });
  test("failure does not throw (and keeps the previous version)", async () => {
    const s = setup("0.2.0", "0.1.0", true);
    assert.equal(await s.run(), false);
    assert.deepEqual(s.saved, []);
  });
  test("save throwing does not throw", async () => {
    assert.equal(await reportDesktopUpdatedOnce({ current: "1", previous: null, report: async () => {}, save: () => { throw new Error("x"); } }), false);
  });
});

describe("createOncePerRun", () => {
  test("only the mount check came: runs once", async () => {
    let n = 0;
    const t = createOncePerRun(async () => void n++);
    await t();
    assert.equal(n, 1);
  });
  test("the event came before the listener (only the mount check fires): runs once", async () => {
    let n = 0;
    const t = createOncePerRun(async () => void n++);
    await t(); // mount check
    assert.equal(n, 1);
  });
  test("event and mount both come (even at the same time): runs once", async () => {
    let n = 0;
    const t = createOncePerRun(async () => { await Promise.resolve(); n++; });
    await Promise.all([t(), t()]);
    await t();
    assert.equal(n, 1);
  });
  test("a failing run does not throw", async () => {
    const t = createOncePerRun(async () => { throw new Error("x"); });
    await t();
  });
  test("after a failure the next call runs again", async () => {
    let n = 0;
    const t = createOncePerRun(async () => { n++; if (n === 1) throw new Error("down"); });
    await t();
    await t();
    assert.equal(n, 2);
  });
  test("after a success it does not run again", async () => {
    let n = 0;
    const t = createOncePerRun(async () => void n++);
    await t();
    await t();
    assert.equal(n, 1);
  });
  test("a failed report is called again on the second connection, not after success", async () => {
    let calls = 0;
    const saved: string[] = [];
    const t = createOncePerRun(() =>
      reportDesktopUpdatedOrThrow({
        current: "2", previous: "1",
        report: async () => { calls++; if (calls === 1) throw new Error("down"); },
        save: (v) => void saved.push(v),
      }),
    );
    await t();
    assert.equal(calls, 1);
    assert.deepEqual(saved, []);
    await t();
    assert.equal(calls, 2);
    await t();
    assert.equal(calls, 2);
    assert.deepEqual(saved, ["2"]);
  });
});
