import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { reportDesktopUpdatedOnce } from "../api/desktop-updated-util";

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
