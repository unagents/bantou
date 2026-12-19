// 本物の adapter（agents/codex の queue.ts と notice.ts）に偽の `codex queue` をつないで、notice-delivery まで通す
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createCodexQueueRunner } from "../src/agents/codex/queue.js";
import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import { createNoticeDelivery, MAX_RESENDS } from "../src/notice-delivery.js";
import type { AgentHome, NoticeSession } from "../src/agents/types.js";
import { testTmp } from "./helpers/test-tmp.js";

const exe = fileURLToPath(new URL("./helpers/fake-codex-queue.mjs", import.meta.url));
const work = mkdtempSync(join(testTmp(), "tmp-nda-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

function rig() {
  const dir = mkdtempSync(join(work, "h-"));
  const home: AgentHome = { id: "default", env: { CODEX_HOME: dir }, dir };
  const setMode = (m: string): void => writeFileSync(join(dir, "mode"), m);
  const entered = (): string[] => (existsSync(join(dir, "entered.log")) ? readFileSync(join(dir, "entered.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string) : []);
  // 打ち切りは 1500ms（偽の queue は本物の node の process。並べて流して重い時、400ms では起動の前に打ち切られて「入らない」回があった）。遅い役（slow-in・slow-out）は 5 秒待つので、打ち切りより長いまま
  const runQueue = createCodexQueueRunner({ exe: () => exe, log: () => {}, timeoutMs: 1500 });
  const session: NoticeSession = { running: true, state: () => "idle", firstTurnStarted: true, afterAbort: false, write: async () => {} };
  const notice = createCodexEnqueueNotice({ runQueue, confirm: async () => false, log: () => {}, timeoutMs: 10 });
  let t = 1_000_000;
  const disk = new Map<string, unknown>();
  const d = createNoticeDelivery({
    enqueue: (_s, text, o) => notice({ route: o.route, conversationId: "c1", text, home, session }),
    probe: () => ({ running: true, state: "idle", conversationId: "c1", afterAbort: false, firstTurnStarted: true }),
    hasNotice: async (_s, text, _c, since = 0) => entered().filter((x) => x === text).length > since,
    begin: async (_s, text) => entered().filter((x) => x === text).length,
    log: (m) => { if (process.env.DBG) console.log(m); },
    now: () => t,
    timerMs: 0,
  });
  const body = "[messenger message from p]\nA";
  return { d, setMode, entered, body, advance: (ms: number) => void (t += ms), disk };
}

test("queue が遅れて戻るが入っている: 入れ直さず、記録で確かめて 1 回だけ", async () => {
  const r = rig();
  r.setMode("slow-in");
  r.d.submit("s", { from: "p", text: "A" });
  await r.d.settle("s");
  await r.d.poke("s");
  assert.equal(r.entered().length, 1);
  assert.equal(r.d.pendingCount("s"), 0);
  r.advance(120_000);
  await r.d.poke("s");
  assert.equal(r.entered().length, 1);
});

test("signal で終わる（入っていない）: handed のまま。待機中が続けば 1 回だけ入れ直し、入ったら止まる", async () => {
  const r = rig();
  r.setMode("signal");
  r.d.submit("s", { from: "p", text: "A" });
  await r.d.settle("s");
  assert.equal(r.d.snapshot("s")[0].status, "handed");
  r.setMode("in");
  for (let i = 0; i < 6; i++) { r.advance(20_000); await r.d.poke("s"); } // 待機中が続いても記録に出ない → held → 渡し直し
  assert.equal(r.entered().length, 1);
  assert.equal(r.d.pendingCount("s"), 0);
});

test("遅れて戻り入っていない: handed のまま（すぐ入れ直さない）。待機中が続けば入れ直す", async () => {
  const r = rig();
  r.setMode("slow-out");
  r.d.submit("s", { from: "p", text: "A" });
  await r.d.settle("s");
  assert.equal(r.d.snapshot("s")[0].status, "handed");
  assert.equal(r.entered().length, 0);
  r.setMode("in");
  for (let i = 0; i < 6; i++) { r.advance(20_000); await r.d.poke("s"); }
  assert.equal(r.entered().length, 1);
  assert.equal(r.d.pendingCount("s"), 0);
});

test("終了 code 1 で入っていない: held に戻して入れ直す。入ったら 1 回", async () => {
  const r = rig();
  r.setMode("exit1");
  r.d.submit("s", { from: "p", text: "A" });
  await r.d.settle("s");
  assert.equal(r.d.snapshot("s")[0].status, "held");
  r.setMode("in");
  await r.d.poke("s");
  await r.d.poke("s");
  assert.equal(r.entered().length, 1);
  assert.equal(r.d.pendingCount("s"), 0);
});

test("渡し直しの上限: 確かな失敗が続いても MAX_RESENDS + 1 回で止まる", async () => {
  const r = rig();
  r.setMode("exit1");
  r.d.submit("s", { from: "p", text: "A" });
  for (let i = 0; i < 12; i++) { r.advance(20_000); await r.d.poke("s"); }
  assert.equal(r.d.snapshot("s")[0].status, "held");
  assert.ok(r.d.snapshot("s")[0].resends > MAX_RESENDS);
  // 止まった後は渡さない（exit1-in に替えても増えない）
  r.setMode("exit1-in");
  for (let i = 0; i < 5; i++) { r.advance(20_000); await r.d.poke("s"); }
  assert.equal(r.entered().length, 0);
});

test("渡し直しの上限: 入って exit 1 が続いても、入る回数は MAX_RESENDS + 1 以内", async () => {
  const r = rig();
  r.setMode("exit1-in");
  r.d.submit("s", { from: "p", text: "A" });
  for (let i = 0; i < 12; i++) { r.advance(20_000); await r.d.poke("s"); }
  assert.ok(r.entered().length <= MAX_RESENDS + 1, `entered=${r.entered().length}`);
});

test("渡し直しの上限: 入ったか分からない（時間切れ）が続いても入れ直しは MAX_RESENDS 回まで", async () => {
  const r = rig();
  r.setMode("slow-in");
  // 記録に出ない（hasNotice が false）形: 入ったが読み手が見ない = 入れ直しが続く道
  const r2 = rig();
  r2.setMode("slow-out");
  r2.d.submit("s", { from: "p", text: "A" });
  for (let i = 0; i < 12; i++) { r2.advance(20_000); await r2.d.poke("s"); }
  assert.equal(r2.entered().length, 0);
  assert.ok(r2.d.snapshot("s")[0].resends <= MAX_RESENDS + 1);
  void r; void mkdirSync; void appendFileSync;
});
