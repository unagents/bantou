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

// 旧 delivery（再送の loop・poke 駆動）の動きの test。状態機械に置き換わったため skip。同じ決まりは notice-delivery-model / notice-delivery-random の test が確かめる
test.skip("A1: スリープの依頼の文は、確かめ中のまま残っても、眠った直後に起こさない・預かりに数えない・file に残さない・再送しない", async () => {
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

// 旧 delivery（再送の loop・poke 駆動）の動きの test。状態機械に置き換わったため skip。同じ決まりは notice-delivery-model / notice-delivery-random の test が確かめる
test.skip("A1: 眠る直前に処理が済んだ知らせ（記録に在る）は、確かめ直して預かりから外し、起こさない。記録に無い物は起こす", async () => {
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

// 旧 delivery（再送の loop・poke 駆動）の動きの test。状態機械に置き換わったため skip。同じ決まりは notice-delivery-model / notice-delivery-random の test が確かめる
test.skip("A3: 改名で預かりと file が引き継がれ、前の名前の file は消える。壊れた file があっても起動が止まらない", async () => {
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

import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeSession } from "../src/agents/types.js";

test("B: 場面の表（状態 × 道 × 書きかけ）。選択・許可・質問（needs-input）・不明・起動中は 0 byte。待機中の端末の道だけが書く", async () => {
  const home: AgentHome = { id: "default", env: {}, dir: "/h" };
  const states = ["needs-input", "unknown", "working", "idle"] as const;
  // 道: queue = 会話の列（最初の turn の後・中断でない）、first = 最初の turn の前、abort = 中断の後
  const modes = ["queue", "first", "abort"] as const;
  const table: string[] = [];
  for (const state of states) {
    for (const mode of modes) {
      for (const draft of [false, true]) {
        const bytes: Buffer[] = [];
        let queuedCalls = 0;
        const n = createCodexEnqueueNotice({ runQueue: async () => (queuedCalls++, { code: 0 }), confirm: async () => true, log: () => {}, sleep: async () => {} });
        const session: NoticeSession = {
          running: true,
          state: () => state,
          firstTurnStarted: mode !== "first",
          afterAbort: mode === "abort",
          hasDraft: () => draft,
          write: async (p) => void bytes.push(...p.steps.map((s) => s.bytes)),
        };
        const r = await n({ conversationId: mode === "first" ? undefined : "c1", text: "hello", home, session: { ...session, awaitConversationId: async () => "c1" } as NoticeSession });
        const total = bytes.reduce((a, b) => a + b.length, 0);
        const verdict = !r.queued ? (r.reason === "user-draft" ? "預かる" : "断る/預かる") : queuedCalls > 0 ? "列に入れる" : "端末に送る";
        table.push(`${state}/${mode}/draft=${draft}: ${verdict} ${total}B`);
        if (state === "needs-input" || state === "unknown") assert.equal(total, 0, `${state}/${mode}`);
        if (mode === "queue") assert.equal(total, 0, "列は端末に書かない");
        if (mode !== "queue" && state !== "idle") assert.equal(r.queued, false);
        if (mode !== "queue" && state === "idle" && draft) assert.equal(total, 0);
        if (mode !== "queue" && state === "idle" && !draft) assert.ok(total > 0 && r.queued);
      }
    }
  }
  console.log(table.join("\n"));
});
