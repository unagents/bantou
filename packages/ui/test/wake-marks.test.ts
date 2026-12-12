import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createWakeMarks } from "../composables/wakeMarks";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createWakeMarks", () => {
  test("a marked session is not run again; the mark goes when the job ends (success or failure)", async () => {
    const m = createWakeMarks(1000);
    let release!: () => void;
    const first = m.run("a", () => new Promise<void>((r) => (release = r)));
    assert.equal(m.has("a"), true);
    assert.equal(await m.run("a", async () => {}), false);
    release();
    assert.equal(await first, true);
    assert.equal(m.has("a"), false);
    await assert.rejects(m.run("a", async () => Promise.reject(new Error("x"))));
    assert.equal(m.has("a"), false);
  });

  test("a job that never comes back stops blocking after the timeout, and its late end keeps the newer mark", async () => {
    const m = createWakeMarks(30);
    let releaseHung!: () => void;
    void m.run("a", () => new Promise<void>((r) => (releaseHung = r)));
    await sleep(60);
    assert.equal(m.has("a"), false);
    let releaseNew!: () => void;
    const second = m.run("a", () => new Promise<void>((r) => (releaseNew = r)));
    releaseHung();
    await sleep(0);
    assert.equal(m.has("a"), true);
    releaseNew();
    assert.equal(await second, true);
    assert.equal(m.has("a"), false);
  });
});
