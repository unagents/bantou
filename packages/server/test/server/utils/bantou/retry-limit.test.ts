// AP9-14: 再試行の上限（送信箱）。develop の PR #31 の前（c25af0de）と同じ値・同じ動きであることを、同じ test を両方で流して示す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOutbox, OUTBOX_REJECT_AFTER, OUTBOX_RETRY_MAX_MS, OUTBOX_RETRY_MIN_MS } from "../../../../server/utils/bantou/outbox";

test("再試行の上限: 定数（5 回続けて受け付けられなければ脇に置く・送り直しの間は 5 秒〜60 秒）", () => {
  assert.equal(OUTBOX_REJECT_AFTER, 5);
  assert.equal(OUTBOX_RETRY_MIN_MS, 5_000);
  assert.equal(OUTBOX_RETRY_MAX_MS, 60_000);
});

test("再試行の上限: 受け付けられない error は 5 回で止まり、それ以上は送らない", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-retry-"));
  let attempts = 0;
  try {
    const ob = await createOutbox({
      workspace: ws,
      send: async (_to, text) => {
        if (JSON.parse(text)["report-id"] === "r-bad-1") { attempts++; throw new Error("body too large"); }
        return { to_id: "p" };
      },
      brokerVersion: async () => "0.14.3",
      peerAlive: async () => true,
      log: () => {},
      retryMinMs: 0,
      retryMaxMs: 0,
    });
    await ob.enqueue({ id: "r-bad-1", to: "cap-a", worker_id: "bad", body: { status: "success", content: "x", "report-id": "r-bad-1" } });
    for (let i = 0; i < 12; i++) { await ob.flush(); await new Promise((r) => setTimeout(r, 5)); }
    assert.equal(attempts, 5, "5 回で止まる");
  } finally { await rm(ws, { recursive: true, force: true }); }
});
