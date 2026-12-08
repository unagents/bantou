/**
 * 貼ってから Enter までの間に利用者が打った物が、知らせと混ざらない事（core の溜め + codex の enqueueNotice）。
 * 入力欄の模型（FakeCodexInput）を端末とし、利用者の入力は core.userInput（全部の viewer の入口）から入れる。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore } from "../src/core.js";
import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeSession } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { FakeCodexInput } from "./fake-codex-input.js";

const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };
const NOTICE = "[bantou] 知らせ: 次の作業を見る";
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup(opts: { onRefresh?: (fake: FakeCodexInput) => void; onPaste?: () => void } = {}) {
  let refreshes = 0;
  const fake = new FakeCodexInput();
  const writes: { who: "center" | "user"; data: string }[] = [];
  let who: "center" | "user" = "user";
  const core = createCore({ activityOf: () => fake.activity });
  core.register("s");
  core.attach("s", {
    input: (d) => {
      writes.push({ who, data: d.toString("utf8") });
      fake.write(d.toString("utf8"));
    },
    resize: () => {},
  });
  const logs: string[] = [];
  const session: NoticeSession = {
    running: true,
    refresh: async () => {
      await wait(5);
      // 1 回目は貼る前の確かめ。2 回目が貼った後の見直し
      if (++refreshes === 2) opts.onRefresh?.(fake);
    },
    state: (): SessionActivity => fake.activity,
    firstTurnStarted: true,
    afterAbort: true,
    hasDraft: () => core.userDraft("s"),
    markDraft: (t) => {
      if (t !== undefined) core.markLeftover("s", t);
    },
    holdInput: (ms) => core.holdUserInput?.("s", ms) ?? null,
    write: async (plan) => {
      for (const st of plan.steps) {
        who = "center";
        core.input("s", st.bytes);
        who = "user";
        if (st.bytes.toString("utf8").startsWith("\x1b[200~")) opts.onPaste?.();
      }
    },
  };
  const enqueue = createCodexEnqueueNotice({
    runQueue: async () => ({ code: 0 }),
    confirm: async () => true,
    log: (m) => logs.push(m),
    timeoutMs: 0,
  });
  const user = (t: string): void => void core.userInput("s", Buffer.from(t, "utf8"));
  return { fake, core, writes, logs, session, enqueue, user };
}

const KEYS: { label: string; keys: string; check(f: FakeCodexInput): void }[] = [
  { label: "1 文字", keys: "x", check: (f) => { assert.deepEqual(f.submitted, [NOTICE]); assert.equal(f.text(), "x"); } },
  { label: "1 行 + Enter", keys: "hello\r", check: (f) => assert.deepEqual(f.submitted, [NOTICE, "hello"]) },
  { label: "Esc", keys: "\x1b", check: (f) => { assert.deepEqual(f.submitted, [NOTICE]); assert.equal(f.text(), ""); } },
];

for (const at of [0, 50, 149, 151]) {
  for (const k of KEYS) {
    test(`貼った ${at} ms 後に利用者が「${k.label}」: 知らせと別の発言になり、打った物は順番どおり Enter の後に流れる`, async () => {
      let typed = false;
      const h = setup({ onPaste: () => void setTimeout(() => { typed = true; h.user(k.keys); }, at) });
      const r = await h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session });
      await wait(Math.max(0, at - 150) + 20);
      assert.ok(typed);
      assert.equal(r.queued, true, JSON.stringify(r));
      k.check(h.fake);
      // 書いた順: center の貼り付け → center の Enter → 利用者の打鍵
      const seq = h.writes.map((w) => `${w.who}:${w.data}`);
      assert.deepEqual(seq, [`center:\x1b[200~${NOTICE}\x1b[201~`, "center:\r", `user:${k.keys}`]);
    });
  }
}

for (const k of KEYS) {
  test(`Enter の直後に利用者が「${k.label}」: そのまま流れる`, async () => {
    const h = setup();
    const r = await h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session });
    h.user(k.keys);
    assert.equal(r.queued, true);
    k.check(h.fake);
  });
}

test("溜めている間も、端末の自動応答（位置の返事）は止めずに流す", async () => {
  const h = setup({ onPaste: () => void setTimeout(() => h.user("\x1b[12;5R"), 20) });
  const p = h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session });
  await wait(40);
  assert.ok(h.writes.some((w) => w.data === "\x1b[12;5R"), "自動応答が Enter より前に流れていない");
  await p;
  assert.ok(h.core.resize("s", 100, 40));
});

test("見直しの間に許可待ちになった: Enter を送らず、画面が出る前に打った Enter などは流さず捨て、log に 1 行", async () => {
  const h = setup({ onRefresh: (f) => void (f.activity = "needs-input"), onPaste: () => void setTimeout(() => h.user("y\r"), 50) });
  const p = h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session });
  const r = await p;
  assert.equal(r.queued, false);
  assert.ok(!h.writes.some((w) => w.data.includes("\r")), "Enter が端末に届いた");
  assert.ok(!h.writes.some((w) => w.who === "user"), "許可の画面へ利用者の溜めた入力が流れた");
  assert.equal(h.logs.filter((l) => l.includes("流さず捨てた")).length, 1);
  assert.ok(!h.logs.some((l) => l.includes("y")), "打った文が log に出た");
  // 溜めは終わっている: 後の入力はそのまま流れる
  h.user("z");
  assert.ok(h.writes.some((w) => w.who === "user" && w.data === "z"));
});

test("見直しの間に作業中になった（待機中でなくなった）: Enter を送らず、溜めた入力は順番どおり流す", async () => {
  const h = setup({ onRefresh: (f) => void (f.activity = "working"), onPaste: () => void setTimeout(() => h.user("ab"), 30) });
  const p = h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session });
  const r = await p;
  assert.equal(r.queued, false);
  assert.deepEqual(h.writes.map((w) => w.who + ":" + w.data), [`center:\x1b[200~${NOTICE}\x1b[201~`, "user:ab"]);
});

test("溜める時間の上限を過ぎた: 溜めた分を流し、Enter は送らない（今までの取りやめ）", async () => {
  const h = setup({ onPaste: () => void setTimeout(() => h.user("q"), 30) });
  const p = h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session, });
  h.session.refresh = async () => void (await wait(600));
  const r = await p;
  assert.equal(r.queued, false);
  assert.ok(!h.writes.some((w) => w.data === "\r"));
  assert.ok(h.writes.some((w) => w.who === "user" && w.data === "q"));
});

test("Enter の後に流した文は、実行中の書きかけとして数える", async () => {
  const h = setup({ onPaste: () => void setTimeout(() => h.user("abc"), 30) });
  const p = h.enqueue({ conversationId: "c1", text: NOTICE, home, session: h.session });
  await p;
  assert.equal(h.core.userDraft("s"), true);
});
