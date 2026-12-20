import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ABORT_PREFIX, NUDGE_TEXT } from "../src/notice-delivery.js";
import { createCodexEnqueueNotice, DRAFT_IDLE_QUEUE_MS } from "../src/agents/codex/notice.js";
import { applyDraftInput, createCore, type DraftEstimate } from "../src/core.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { fileURLToPath } from "node:url";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createJsonListStore } from "../src/store.js";
import type { AgentHome, NoticeSession, SendPlan } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";

const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };

// ---- 1. 発言の直後の止め ----
// codex の session は常に会話の道（app-server）。偽の app-server（initialize → thread/start 等に応える）を実行 file にする
const FAKE_CODEX_APP_SERVER = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
let dir: string;
let savedPath: string | undefined;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(process.cwd(), ".test-tmp-live3b-"));
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), "#!/bin/sh\necho 'codex-cli 9.9.9'\n", { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${savedPath ?? ""}`;
  config = parseConfig({ workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const s of m.list()) await m.stop(s.name).catch(() => {});
  process.env.PATH = savedPath;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function smgr(idWaitMs: number, pendingFor: () => number) {
  const map = new Map<string, RcStatus & { conversationId?: string }>();
  let stoppedAt = 0;
  let enterAt = 0;
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const sup = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => { stoppedAt ||= Date.now(); map.delete(n); },
    start: async (n: string) => { const s = map.get(n)!; s.state = "connected"; s.pid = 1; s.startedAt = "t"; s.startSeq = (s.startSeq ?? 0) + 1; return { ...s }; },
    stop: async (n: string) => { stoppedAt = Date.now(); const s = map.get(n)!; s.state = "stopped"; return { ...s }; },
    setInstructions: () => {}, setAddDirs: () => {}, setOutputStyle: () => {}, setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
    noticeProbe: () => ({ running: true, afterAbort: false, firstTurnStarted: true, busyStartup: false, ready: true, enterPendingAt: enterAt > 0 && Date.now() - enterAt < pendingFor() ? enterAt : 0 }),
  } as unknown as RemoteControlSupervisor;
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: sup, store, log: () => {}, waitMs: 0, conversationIdWaitMs: idWaitMs, conversation: { codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX_APP_SERVER] } });
  mgrs.push(mgr);
  return { mgr, map, enter: () => void (enterAt = Date.now()), stoppedAt: () => stoppedAt };
}

test("1. Enter の直後（turn がまだ記録に出ない間）は、id が分かっていても改名の止めを待つ", async () => {
  const t = smgr(3_000, () => 400);
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  t.map.get("a")!.conversationId = "conv-1";
  t.enter();
  const t0 = Date.now();
  await t.mgr.update({ name: "a", newName: "b" });
  assert.ok(t.stoppedAt() - t0 >= 350, `止めが早すぎる: ${t.stoppedAt() - t0} ms`);
});

test("1. turn が始まらないまま上限を過ぎたら止める（待つのは上限まで）", async () => {
  const t = smgr(300, () => 60_000);
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  t.map.get("a")!.conversationId = "conv-1";
  t.enter();
  const t0 = Date.now();
  await t.mgr.update({ name: "a", newName: "b" });
  const d = t.stoppedAt() - t0;
  assert.ok(d >= 250 && d < 2_000, `${d} ms`);
});

// ---- 2. 取りやめた時の後始末 ----
function noticeRig(o: { states: SessionActivity[]; drafts?: boolean[]; afterAbort?: boolean; idleMs?: number}) {
  const written: string[] = [];
  const queued: string[] = [];
  const marked: (string | undefined)[] = [];
  let si = 0;
  let di = 0;
  const session: NoticeSession = {
    running: true,
    state: () => o.states[Math.min(si++, o.states.length - 1)],
    firstTurnStarted: true,
    afterAbort: o.afterAbort ?? false,
    hasDraft: () => (o.drafts ?? [false])[Math.min(di++, (o.drafts ?? [false]).length - 1)],
    markDraft: (t) => void marked.push(t),
    draftIdleMs: () => o.idleMs ?? 0,
    write: async (p: SendPlan) => void written.push(...p.steps.map((s) => s.bytes.toString())),
  };
  const notice = createCodexEnqueueNotice({ runQueue: async (a) => (queued.push(a[a.length - 1]), { code: 0 }), confirm: async () => true, log: () => {}, timeoutMs: 20, sleep: async () => {} });
  return { written, queued, marked, run: (route?: "terminal" | "queue", extra: { text?: string; nudge?: boolean } = {}) => notice({ conversationId: "c1", text: extra.text ?? "hi\nthere", home, session, ...(route ? { route } : {}), ...(extra.nudge ? { nudge: true } : {}) }) };
}

test("2. 取りやめたら何も送らず（貼った文を消す key は使わない）、残った文を覚える", async () => {
  const r = noticeRig({ states: ["idle", "working", "idle"], drafts: [false, false, false, false, false] });
  const res = await r.run("terminal");
  assert.deepEqual(res, { queued: false, reason: "changed-before-enter" });
  assert.deepEqual(r.written.map((w) => w.includes("\x03")), [false], "paste だけで、Ctrl-C を書かない");
  assert.deepEqual(r.marked, ["hi\nthere"]);
});

test("2. 許可待ち・作業中・利用者が打った時は何も書かず、残った文を覚える", async () => {
  for (const o of [{ states: ["idle", "needs-input", "needs-input"] as SessionActivity[] }, { states: ["idle", "idle", "idle"] as SessionActivity[], drafts: [false, false, true, true] }]) {
    const r = noticeRig(o);
    await r.run("terminal");
    assert.equal(r.written.length, 1, "paste だけ（消す key を書かない）");
    assert.deepEqual(r.marked, ["hi\nthere"]);
  }
});

// ---- 組み合わせ（a の nudge・ABORT_PREFIX × b の書きかけ・2 分の queue） ----
test("組み合わせ: 中断の後に書きかけが 2 分続いても、nudge は書きかけの入力欄に送らず queue にも入れない", async () => {
  const r = noticeRig({ states: ["idle"], drafts: [true], afterAbort: true, idleMs: DRAFT_IDLE_QUEUE_MS + 1 });
  const res = await r.run("terminal", { text: NUDGE_TEXT, nudge: true });
  assert.deepEqual(res, { queued: false, reason: "user-draft" });
  assert.deepEqual(r.written, []);
  assert.deepEqual(r.queued, []);
});

test("組み合わせ: 中断の後の 2 分の書きかけでは、普通の message（ABORT_PREFIX 付き）だけが queue に入る。端末には書かない", async () => {
  const t = `${ABORT_PREFIX}本文`;
  const r = noticeRig({ states: ["idle"], drafts: [true], afterAbort: true, idleMs: DRAFT_IDLE_QUEUE_MS });
  const res = await r.run(undefined, { text: t });
  assert.equal(res.queued, true);
  assert.deepEqual(r.queued, [t]);
  assert.deepEqual(r.written, []);
});

test("組み合わせ: 2 分に満たなければ queue に入れず預かる", async () => {
  const r = noticeRig({ states: ["idle"], drafts: [true], afterAbort: true, idleMs: DRAFT_IDLE_QUEUE_MS - 1 });
  const res = await r.run(undefined, { text: `${ABORT_PREFIX}本文` });
  assert.deepEqual(res, { queued: false, reason: "user-draft" });
  assert.deepEqual(r.queued, []);
});

test("組み合わせ: ABORT_PREFIX 付きの文が取りやめで残った時、残った文として prefix 込みで覚える（照合は文全体）", async () => {
  const t = `${ABORT_PREFIX}本文`;
  const r = noticeRig({ states: ["idle", "needs-input", "needs-input"], afterAbort: true });
  const res = await r.run("terminal", { text: t });
  assert.deepEqual(res, { queued: false, reason: "changed-before-enter" });
  assert.deepEqual(r.marked, [t]);
});

// ---- 3. 書きかけの見積り ----
const est = (...inputs: string[]): DraftEstimate => {
  const st: DraftEstimate = { buf: [], unknown: false };
  for (const i of inputs) applyDraftInput(st, i);
  return st;
};
const has = (s: DraftEstimate): boolean => s.unknown || s.buf.length > 0;

test("3. 打って全部消したら書きかけ無し（Backspace・Ctrl-H・Ctrl-U・Ctrl-W・Ctrl-C・Enter）", () => {
  assert.equal(has(est("a", "b", "\x7f", "\x7f")), false);
  assert.equal(has(est("ab", "\x08\x08")), false);
  assert.equal(has(est("abc", "\x15")), false);
  assert.equal(has(est("foo bar", "\x17", "\x17")), false);
  assert.equal(has(est("abc", "\x03")), false);
  assert.equal(has(est("abc", "\r")), false);
  assert.equal(has(est("ab", "\x7f")), true);
  assert.equal(has(est("\x1b[200~line1\nline2\x1b[201~", "\x15")), true, "複数行・貼り付けの Ctrl-U は最後の行だけ: unknown");
  assert.equal(has(est("a\nb", "\x15")), true, "改行を含む Ctrl-U は unknown");
  assert.equal(has(est("a\nb", "\x03")), false, "文が在れば Ctrl-C で空");
});

test("3. 全角・結合文字・複数の key が 1 つの data で届く場合", () => {
  assert.equal(has(est("あい", "\x7f", "\x7f")), false);
  assert.equal(has(est("あい\x7f\x7f")), false);
  assert.equal(has(est("é", "\x7f")), false, "結合文字は 1 つ");
  assert.equal(has(est("🇯🇵", "\x7f")), false);
  assert.equal(has(est("\x1b[200~日本語\x1b[201~", "\x7f\x7f")), true);
  assert.equal(has(est("\x1b[200~日本語\x1b[201~\x7f\x7f\x7f")), false);
});

test("3. 分からない操作（矢印・Tab・mouse・Esc 2 回・履歴）は書きかけ在りの側。Enter・Ctrl-U で戻る", () => {
  for (const k of ["\x1b[A", "\x1b[B", "\x1b[D", "\x1b[<0;10;5M", "\x1bOA", "\x0b", "\x10", "\x0e", "\x12", "\x19", "\x1b[18~", "\x1bz"]) {
    assert.equal(has(est("a", "\x7f", k)), true, JSON.stringify(k));
  }
  assert.equal(has(est("a", "\t")), true, "待機中の Tab は送信か無変化");
  assert.equal(has(est("a", "\x7f", "\t")), false, "空の Tab は何もしない");
  assert.equal(has(est("\x1b[A", "\x15")), true, "unknown は Ctrl-U で戻らない");
  assert.equal(has(est("\x1b[A", "\r")), false);
  assert.equal(has(est("a\x7f", "\x1b", "\x1b[I")), false, "Esc 1 回・focus は影響しない");
});

test("3. core.userDraft: 打って消すと書きかけ無し。turn の開始で戻す", () => {
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.userInput("s", Buffer.from("x"));
  assert.equal(core.userDraft("s"), true);
  core.userInput("s", Buffer.from("\x7f"));
  assert.equal(core.userDraft("s"), false);
  core.userInput("s", Buffer.from("\x1b[A"));
  assert.equal(core.userDraft("s"), true);
  core.resetUserDraft("s");
  assert.equal(core.userDraft("s"), false);
  core.userInput("s", Buffer.from("hi\r"));
  assert.ok(core.userEnterAt("s") > 0);
});

test("3. 書きかけ在りで入力が 2 分無く待機中の中断の後は、端末に書かず queue に入れる", async () => {
  const idle = noticeRig({ states: ["idle"], drafts: [true], afterAbort: true, idleMs: DRAFT_IDLE_QUEUE_MS });
  const a = await idle.run("terminal");
  assert.equal(a.queued, true);
  assert.equal(idle.written.length, 0);
  assert.deepEqual(idle.queued, ["hi\nthere"]);
  const recent = noticeRig({ states: ["idle"], drafts: [true], afterAbort: true, idleMs: 5_000 });
  assert.deepEqual(await recent.run("terminal"), { queued: false, reason: "user-draft" });
  assert.equal(recent.written.length, 0);
});

test("3. 乱数: 打って消した列は見積りが 0 に戻り、書き残しがあれば在る", () => {
  let seed = 7;
  const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  const chars = ["a", "あ", "é", "🙂", " "];
  for (let i = 0; i < 300; i++) {
    const n = 1 + rnd(8);
    const st: DraftEstimate = { buf: [], unknown: false };
    const parts: string[] = [];
    for (let k = 0; k < n; k++) parts.push(chars[rnd(chars.length)]);
    applyDraftInput(st, parts.join(""));
    assert.equal(st.buf.length, n);
    const back = rnd(n + 1);
    applyDraftInput(st, "\x7f".repeat(back));
    assert.equal(has(st), back < n);
    applyDraftInput(st, "\x15");
    assert.equal(has(st), false);
  }
});

// ---- 実測（codex-cli 0.174.0）に合わせた見積り ----
test("3. 実測: 許可・選択・質問の画面での key は入力欄を変えない", () => {
  const st: DraftEstimate = { buf: [], unknown: false };
  applyDraftInput(st, "abc\x1b[200~paste\x1b[201~\x1b[A", "needs-input");
  assert.equal(has(st), false);
  applyDraftInput(st, "x", "idle");
  applyDraftInput(st, "\x7f\x1b[A\r", "needs-input");
  assert.deepEqual(st.buf, ["x"]);
});

test("3. 実測: Tab は実行中なら順番待ち（中断で unknown）。順番待ちの文が記録に出れば消える", () => {
  const core = createCore({ activityOf: () => "working" });
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.userInput("s", Buffer.from("abc\t"));
  assert.equal(core.userDraft("s"), false, "順番待ちに移った");
  core.noteTurnAborted("s");
  assert.equal(core.userDraft("s"), true, "中断で入力欄に戻る");
});

test("3. 実測: turn の開始では戻さない。Enter で送った物が記録に出た時だけ戻す", () => {
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.userInput("s", Buffer.from("abc"));
  assert.equal(core.consumeUserSubmit("s"), false);
  assert.equal(core.userDraft("s"), true, "center の turn の開始で消えない");
  core.userInput("s", Buffer.from("\r"));
  assert.equal(core.consumeUserSubmit("s"), true);
  assert.equal(core.userDraft("s"), false);
});

test("3. 実測: 待機中の Tab の後は、利用者の発言が記録に出れば空", () => {
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.userInput("s", Buffer.from("abc\t"));
  assert.equal(core.userDraft("s"), true);
  assert.equal(core.consumeUserSubmit("s"), true);
  assert.equal(core.userDraft("s"), false);
});

test("3. 実測: center の残した文は書きかけとして数え、Ctrl-U（貼り付け扱い）では消えた事にしない", () => {
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.markLeftover("s", "notice");
  assert.equal(core.userDraft("s"), true);
  core.userInput("s", Buffer.from("\x15"));
  assert.equal(core.userDraft("s"), true);
});
