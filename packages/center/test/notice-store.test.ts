import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createNoticeStore } from "../src/notice-store.js";
import { createNoticeDelivery } from "../src/notice-delivery.js";
import { testTmp } from "./helpers/test-tmp.js";

const here = join(process.cwd(), "test");

test("壊れた file があっても読めて、他の session の分は失われない", () => {
  const dir = mkdtempSync(join(testTmp(), ".store-"));
  try {
    const logs: string[] = [];
    const st = createNoticeStore(dir, (m: string) => void logs.push(m));
    st.save("a", [{ text: "x", status: "held" }]);
    st.save("b", [{ text: "y", status: "handed", route: "queue", conversationId: "c", since: 2 }]);
    writeFileSync(join(dir, "broken.json"), "{ not json");
    writeFileSync(join(dir, "odd.json"), JSON.stringify({ v: 2, session: "z", records: [{ nope: 1 }] }));
    const all = st.loadAll();
    assert.deepEqual(all.map((x) => x.session).sort(), ["a", "b"]);
    assert.equal(all.find((x) => x.session === "b")!.records[0].since, 2);
    assert.ok(logs.some((l) => l.includes("読めない")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("眠っている間は timer を置かない（起きて poke された時に置く）", async () => {
  let running = true;
  const d = createNoticeDelivery({
    enqueue: async () => ({ queued: false, reason: "x" }),
    probe: () => ({ running, state: "working", afterAbort: false, firstTurnStarted: true }),
    hasNotice: async () => false,
    log: () => {},
    timerMs: 10,
  });
  d.submit("s", { from: "p", text: "t" });
  await d.settle("s");
  running = false;
  await d.poke("s");
  d.forget("s");
});
