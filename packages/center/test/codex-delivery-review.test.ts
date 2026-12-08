import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createNoticeStore } from "../src/notice-store.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import type { SessionActivity } from "../src/session-activity.js";

const flush = () => new Promise((r) => setTimeout(r, 15));

function mk(o: { state?: SessionActivity; delivered?: boolean; landed?: boolean; store?: ReturnType<typeof createNoticeStore> } = {}) {
  const sent: string[] = [];
  const woke: string[] = [];
  const b = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => true,
    stateOf: () => o.state ?? "idle",
    enqueue: async (_n, text) => {
      if ((o.state ?? "idle") !== "idle") return { queued: false, reason: "working" };
      sent.push(text);
      return { queued: true, delivered: Promise.resolve(o.delivered ?? true), recheck: async () => o.landed ?? false };
    },
    wake: async (n) => void woke.push(n),
    ...(o.store ? { store: o.store } : {}),
    log: () => {},
  });
  return { b, sent, woke };
}

test("A1: スリープの依頼の文は、確かめ中のまま残っても、眠った直後に起こさない・預かりに数えない・file に残さない・再送しない", async () => {
  const dir = mkdtempSync(join(process.cwd(), "tmp-rev-"));
  try {
    const store = createNoticeStore(join(dir, "p"), () => {});
    const { b, sent, woke } = mk({ delivered: false, store });
    assert.equal(b.notify("s", "sleep please", { transient: true }), true);
    await flush();
    assert.equal(sent.length, 1);
    await b.onSleepChange("s", true);
    await flush();
    assert.deepEqual(woke, []);
    assert.equal(b.delivery.pendingCount("s"), 0);
    assert.equal(existsSync(join(dir, "p")) ? readdirSync(join(dir, "p")).filter((f) => f.endsWith(".json")).length : 0, 0);
    await b.delivery.poke("s", { idle: true, wake: true });
    assert.equal(sent.length, 1, "再送しない");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: 眠る直前に処理が済んだ知らせ（記録に在る）は、確かめ直して預かりから外し、起こさない。記録に無い物は起こす", async () => {
  const a = mk({ delivered: false, landed: true });
  a.b.deliverAwake("s", { from_name: "o", text: "x" });
  await flush();
  assert.equal(a.b.delivery.pendingCount("s"), 1);
  await a.b.onSleepChange("s", true);
  assert.deepEqual(a.woke, []);
  const c = mk({ delivered: false, landed: false });
  c.b.deliverAwake("s", { from_name: "o", text: "x" });
  await flush();
  await c.b.onSleepChange("s", true);
  assert.deepEqual(c.woke, ["s"]);
});

test("A3: 改名で預かりと file が引き継がれ、前の名前の file は消える。壊れた file があっても起動が止まらない", async () => {
  const dir = mkdtempSync(join(process.cwd(), "tmp-rev-"));
  try {
    const store = createNoticeStore(join(dir, "p"), () => {});
    const a = mk({ state: "working", store });
    a.b.deliverAwake("old", { from_name: "o", text: "keep" });
    await flush();
    await a.b.onRenamed("old", "new");
    await flush();
    assert.equal(a.b.delivery.pendingCount("old"), 0);
    assert.equal(a.b.delivery.pendingCount("new"), 1);
    const all = store.loadAll();
    assert.deepEqual(all.map((x) => x.session), ["new"]);
    // 別の名前で作り直した session には渡らない
    const again = mk({ state: "idle", store });
    await flush();
    assert.deepEqual(again.sent.map((t) => t.includes("keep")), [true]);
    writeFileSync(join(dir, "p", "zz.json"), "{broken");
    writeFileSync(join(dir, "p", "yy.json"), "null");
    assert.doesNotThrow(() => mk({ store }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
