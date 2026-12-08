/**
 * e. http の入力の口（POST /sessions/:name/input）から入れた利用者の 1 行 + Enter が、codex に知らせを貼っている最中でも、知らせと別の発言になる。
 * 端末は入力欄の模型（FakeCodexInput）。core・http は daemon と同じ物（startHttpServer に core を渡す）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { startHttpServer } from "../src/http.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeSession } from "../src/agents/types.js";
import { FakeCodexInput } from "./fake-codex-input.js";

const TOKEN = "test-token-0123456789";
const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };
const NOTICE = "[bantou] 知らせ: http の口";
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("e. 貼っている最中に http の入力の口から打った 1 行 + Enter が、知らせと別の発言になる", async () => {
  const fake = new FakeCodexInput();
  const core = createCore({ activityOf: () => fake.activity });
  core.register("s");
  core.attach("s", { input: (d) => fake.write(d.toString("utf8")), resize: () => {} });
  const h = await startHttpServer({
    createServer: () => {
      throw new Error("unused");
    },
    sessionAuth: createSessionTokens(),
    core,
    events: createEventHub(),
    port: 0,
    log: () => {},
    bind: "127.0.0.1",
    token: TOKEN,
  } as never);
  try {
    const base = `http://127.0.0.1:${(h as { port: number }).port}`;
    let posted: Promise<Response> | null = null;
    const session: NoticeSession = {
      running: true,
      refresh: async () => {},
      state: () => fake.activity,
      firstTurnStarted: true,
      afterAbort: true,
      hasDraft: () => core.userDraft("s"),
      markDraft: (t) => {
        if (t !== undefined) core.markLeftover("s", t);
      },
      holdInput: (ms) => core.holdUserInput?.("s", ms) ?? null,
      write: async (plan) => {
        for (const st of plan.steps) {
          core.input("s", st.bytes);
          // 貼った直後に、利用者が http の口から 1 行 + Enter を打つ（center の Enter より前に届く）
          if (st.bytes.toString("utf8").startsWith("\x1b[200~") && !posted) {
            posted = fetch(`${base}/sessions/s/input`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ data: Buffer.from("hello\r").toString("base64") }) });
            assert.equal((await posted).status, 204);
          }
        }
      },
    };
    const enqueue = createCodexEnqueueNotice({ runQueue: async () => ({ code: 0 }), confirm: async () => true, log: () => {}, timeoutMs: 0 });
    const r = await enqueue({ conversationId: "c1", text: NOTICE, home, session });
    await wait(20);
    assert.ok(posted, "http の口から打った");
    assert.equal(r.queued, true, JSON.stringify(r));
    assert.deepEqual(fake.submitted, [NOTICE, "hello"]);
  } finally {
    await (h as { close(): Promise<void> }).close();
  }
});
