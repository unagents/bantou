/**
 * center が作る代替の引継ぎ（src/handoff-fallback.ts、resession.ts、sessions.ts の wake・setAgent）。
 * agent が引継ぎを書けない場面（jai・上限到達・応答無し・引継ぎ無しの起床・止まっている session の種類替え）で、
 * 「引継ぎの用意 → 起こした時に確かめて再開」が通常の引継ぎと同じに働く事を確かめる。偽の agent・偽の記録だけを使う。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createEventHub } from "../src/events.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { fileURLToPath } from "node:url";
import { createSessionManager, type SessionManager, type SavedSession, type SleepHandoffRef } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createResessioner, firstInputText, SLEEP_REFUSED_PREFIX, ASKING_STALE_MS } from "../src/resession.js";
import { buildFallbackHandoff, FALLBACK_BODY_MAX, FALLBACK_HANDOFF_MARK, FALLBACK_ITEM_CHARS, FALLBACK_MAX_ITEMS, FALLBACK_WAKE_NOTE } from "../src/handoff-fallback.js";
import { wordingFor } from "../src/agents/registry.js";
import { eventsFromHook } from "../src/agents/claude/hook-events.js";
import type { AgentEvent } from "../src/agents/types.js";
import { sleepAskText } from "../src/resession.js";
import { applicableParts, RESESSION_USAGE } from "../src/system-instructions.js";
import type { ConversationEvent } from "../src/conversation/types.js";
import type { SessionInfo } from "../src/sessions.js";
import type { StartupRun } from "../src/startup-input.js";

const ROOT = mkdtempSync(join(tmpdir(), "center-handoff-fallback-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

// ---- 1. 代替の本文の生成 ----

const ev = (e: Record<string, unknown>, seq = 1): ConversationEvent => ({ seq, at: 1_700_000_000_000 + seq, sessionId: "s", ...e }) as unknown as ConversationEvent;

test("代替の本文: 先頭に代替の旨。状況・直近のやり取り（応答は message ごとにまとめる）・上限到達の通知を含む", () => {
  const events = [
    ev({ kind: "user_message", text: "テストを直して", from: { kind: "user" }, queued: false }, 1),
    ev({ kind: "assistant_block", messageId: "m1", index: 0, block: "text", text: "調べます。" }, 2),
    ev({ kind: "assistant_block", messageId: "m1", index: 1, block: "text", text: "原因は X です。" }, 3),
    ev({ kind: "assistant_block", messageId: "m1", index: 2, block: "thinking", text: "" }, 4),
    ev({ kind: "tool_call", toolUseId: "t1", name: "Edit", input: {} }, 5),
    ev({ kind: "notice", level: "error", code: "rate_limit", text: "上限に達した" }, 6),
    ev({ kind: "turn_end", result: "error", reason: "rate_limit" }, 7),
  ];
  const body = buildFallbackHandoff({ session: "pm1", path: "/w/pm1", agent: "jai", agentName: "my-jai", state: "connected", activity: "working", reason: "テスト", events, now: 0 });
  assert.ok(body.startsWith(FALLBACK_HANDOFF_MARK));
  assert.ok(body.includes("agent が書いたものではなく、center が会話の履歴から作った代替"));
  for (const want of ["session: pm1", "作業 dir: /w/pm1", "my-jai（jai）", "作った理由: テスト", "state=connected activity=working", "最後の turn の結果: error（rate_limit）", "[利用者] テストを直して", "[agent] 調べます。原因は X です。", "[道具] Edit", "[通知] rate_limit: 上限に達した"]) {
    assert.ok(body.includes(want), want);
  }
});

test("代替の本文: 履歴が無くても作れる（名前・dir・状態だけ）。長い履歴は末尾の件数・各 600 文字・全体の上限に収める", () => {
  const none = buildFallbackHandoff({ session: "pm1", path: "/w", agent: "claude", reason: "r" });
  assert.ok(none.startsWith(FALLBACK_HANDOFF_MARK) && none.includes("履歴が残っていなかった"));
  const many: ConversationEvent[] = [];
  for (let i = 0; i < 100; i++) many.push(ev({ kind: "user_message", text: `発言${i} ${"あ".repeat(2000)}`, from: { kind: "user" }, queued: false }, i + 1));
  const body = buildFallbackHandoff({ session: "pm1", path: "/w", agent: "claude", reason: "r", events: many });
  assert.ok(!body.includes("発言87 ") && body.includes("発言88 ") && body.includes("発言99 "), `末尾 ${FALLBACK_MAX_ITEMS} 件`);
  assert.ok(body.includes("…（以下略）"));
  assert.ok(body.length <= FALLBACK_BODY_MAX);
  assert.ok(FALLBACK_ITEM_CHARS === 600);
});

test("firstInputText: 代替の引継ぎは起こした時の最初の発言に「代替」と分かる 1 文が入る。形（先頭・本文の囲み）は通常と同じ", () => {
  const base = { id: "c1:x", stored: "memory" as const, session: "s", file: "/d/s.json", result: { ok: true as const, body: "本文" }, kind: "wake" as const };
  const normal = firstInputText(base);
  const fb = firstInputText({ ...base, fallback: true });
  assert.ok(!normal.includes(FALLBACK_WAKE_NOTE));
  assert.ok(fb.includes(FALLBACK_WAKE_NOTE));
  assert.equal(fb.replace(`${FALLBACK_WAKE_NOTE}\n`, ""), normal, "1 文を除けば同じ形");
  assert.ok(fb.includes("--- 引継ぎ ---\n本文\n--- ここまで ---"));
});

// ---- 2. Resessioner（jai のスリープ・5 分の期限・流れた依頼） ----

const HANDOFF_DIR = join(ROOT, "handoffs");
function unit(info: Partial<SessionInfo> = {}, over: { events?: ConversationEvent[]; saveFails?: boolean; sleepNowFails?: boolean; onSave?: () => void } = {}) {
  const state = { info: { name: "pm1", path: "/w/pm1", state: "connected", sleeping: false, source: "session", activity: "idle", agent: "claude", background: { subagents: 0, tasks: 0 }, remote: { running: 0, waitingReply: 0 }, ...info } as unknown as SessionInfo, clock: 1_000_000 };
  const inputs: string[] = [];
  const saved: { id: string; body: string }[] = [];
  const slept: (SleepHandoffRef | undefined)[] = [];
  const failures: string[] = [];
  const logs: string[] = [];
  const res = createResessioner({
    info: () => state.info,
    restartFresh: async () => undefined,
    saveToMemory: async (_s, h) => {
      if (over.saveFails) throw new Error("memory down");
      over.onSave?.();
      await sleep(5);
      saved.push(h);
      return "memory";
    },
    readFromMemory: async (_s, id) => {
      const h = saved.find((x) => x.id === id);
      return h ? { body: h.body } : "missing";
    },
    core: { push: () => undefined, input: (_n, d) => (inputs.push(d.toString()), true) },
    dir: join(HANDOFF_DIR, `u${Math.random().toString(36).slice(2)}`),
    log: (m) => void logs.push(m),
    now: () => state.clock,
    submitDelayMs: 1,
    defer: (fn) => fn(),
    sleepNow: async (_n, ref) => {
      if (over.sleepNowFails) throw new Error("stop できない");
      slept.push(ref);
      state.info = { ...state.info, sleeping: true } as SessionInfo;
    },
    notifySleepFailed: (n, reason) => void failures.push(`${n}:${reason}`),
    ...(over.events ? { fallbackEvents: () => over.events } : {}),
  });
  return { res, state, inputs, saved, slept, failures, logs };
}

test("jai のスリープ: 依頼の 1 行を貼らず、代替の引継ぎを保存して直ちに眠らせる（agent の返事は待たない）", async () => {
  const events = [ev({ kind: "user_message", text: "jai に頼んだ作業", from: { kind: "user" }, queued: false })];
  const u = unit({ agent: "jai" }, { events });
  const r = await u.res.requestSleep("pm1");
  assert.deepEqual({ sleeping: r.sleeping, pending: r.pending, accepted: r.accepted }, { sleeping: true, pending: false, accepted: true });
  assert.deepEqual(u.inputs, [], "依頼を貼らない");
  assert.equal(u.saved.length, 1);
  assert.ok(u.saved[0]!.body.startsWith(FALLBACK_HANDOFF_MARK) && u.saved[0]!.body.includes("jai に頼んだ作業"));
  assert.equal(u.slept.length, 1);
  assert.deepEqual(u.slept[0], { id: u.saved[0]!.id, stored: "memory", fallback: true });
  assert.equal(u.res.pending("pm1"), false);
});

test("jai のスリープ: 作業中などの安全確認は通常と同じに断る。眠らせない・保存しない", async () => {
  const u = unit({ agent: "jai", activity: "working" });
  await assert.rejects(u.res.requestSleep("pm1"), (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX) && /作業中/.test(e.message));
  assert.deepEqual([u.saved.length, u.slept.length], [0, 0]);
});

test("jai 以外（claude・codex）のスリープは今までどおり依頼を貼って引継ぎを待つ（代替で眠らせない）", async () => {
  for (const agent of ["claude", "codex"]) {
    const u = unit({ agent });
    const r = await u.res.requestSleep("pm1");
    assert.equal(r.pending, true);
    assert.ok(u.inputs.length > 0, "依頼を貼る");
    assert.equal(u.slept.length, 0);
    assert.equal(u.saved.length, 0);
  }
});

test("jai の system 指示: session_resession を呼べという記述が無い。claude・codex には在る（jai だけ付かない道具）", () => {
  assert.equal(wordingFor("jai").noResession, true);
  assert.notEqual(wordingFor("claude").noResession, true);
  assert.notEqual(wordingFor("codex").noResession, true);
  // remote-control.ts は resession = (center の MCP が在る && !wording.noResession) で system 指示を組む。jai は false になり、節が付かない
  assert.ok(applicableParts({ session: "pm1", resession: true }).includes(RESESSION_USAGE));
  assert.ok(!applicableParts({ session: "pm1", resession: false }).includes(RESESSION_USAGE));
  assert.ok(RESESSION_USAGE.text({ session: "pm1", resession: true }).includes("session_resession"));
});

test("5 分の取り消しの代わりに代替の引継ぎが確定する（上限到達・認証切れ・応答無し）。失敗の知らせは出さない", async () => {
  const u = unit({ agent: "claude" }, { events: [ev({ kind: "notice", level: "error", code: "rate_limit", text: "上限" })] });
  await u.res.requestSleep("pm1");
  assert.equal(u.inputs.length, 2);
  u.state.clock += ASKING_STALE_MS + 1;
  u.res.onEvents("pm1", []);
  await until(() => u.slept.length === 1);
  assert.deepEqual(u.slept[0], { id: u.saved[0]!.id, stored: "memory", fallback: true });
  assert.ok(u.saved[0]!.body.includes("rate_limit: 上限"));
  assert.deepEqual(u.failures, []);
  assert.equal(u.res.pending("pm1"), false);
});

test("依頼が流れた（引継ぎ無しで turn が終わった）時も、代替の引継ぎで眠らせる", async () => {
  const u = unit({ agent: "codex" });
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", [{ type: "turn-started", at: 1 }, { type: "user-message", at: 2, text: `${sleepAskText()}` }]);
  u.res.onEvents("pm1", [{ type: "turn-ended", at: 3, outcome: "complete", lastMessage: null }]);
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
  assert.deepEqual(u.failures, []);
});

test("代替でも眠らせられない時（停止の失敗・保存の失敗）は、理由つきで画面へ知らせる。眠った事にしない", async () => {
  const a = unit({ agent: "claude" }, { sleepNowFails: true });
  await a.res.requestSleep("pm1");
  a.state.clock += ASKING_STALE_MS + 1;
  a.res.onEvents("pm1", []);
  await until(() => a.failures.length === 1);
  assert.match(a.failures[0]!, /代替の引継ぎでも眠らせられなかった（stop できない）/);
  // memory に届かず file にも書けない（置き場が書けない）: 引継ぎを失うので眠らせない
  await writeFile(join(ROOT, "notadir"), "x");
  const slept: unknown[] = [];
  const c = createResessioner({
    info: () => unit({ agent: "jai" }).state.info,
    restartFresh: async () => undefined,
    saveToMemory: async () => {
      throw new Error("down");
    },
    readFromMemory: async () => "missing",
    core: { push: () => undefined, input: () => true },
    dir: join(ROOT, "notadir", "sub"),
    log: () => undefined,
    sleepNow: async (_n, ref) => void slept.push(ref),
  });
  await assert.rejects(c.requestSleep("pm1"), /引継ぎを保存できない/);
  assert.equal(slept.length, 0);
});

test("makeFallbackHandoff: 通常の引継ぎと同じ置き場（memory が届かなければ file）に保存し、参照に fallback = true。file の本文は先頭に代替の旨", async () => {
  const u = unit({ agent: "claude" }, { saveFails: true });
  const ref = await u.res.makeFallbackHandoff("pm1", "r");
  assert.deepEqual(ref, { id: ref.id, stored: "file", fallback: true });
  assert.ok(u.res.record("pm1")?.body?.startsWith(FALLBACK_HANDOFF_MARK));
  // 起こす時の取り出し: 通常と同じ prepareWake。最初の発言に代替の一文
  const startup: StartupRun = await u.res.prepareWake("pm1", ref);
  assert.ok(startup.prompt.includes(FALLBACK_WAKE_NOTE) && startup.prompt.includes(FALLBACK_HANDOFF_MARK));
  assert.ok(startup.prompt.startsWith("[bantou] スリープから起こした（新しい会話。以前のやり取りは画面の上に表示だけ残っている）。"));
});

// ---- 3. SessionManager（引継ぎ無しの起床・止まっている session の種類替え。会話の道の偽の claude で通す） ----

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
});
let n = 0;
function rig(fb: { fail?: boolean; real?: boolean; sleepReal?: boolean } = {}) {
  const dir = join(ROOT, `r${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const fbCalls: string[] = [];
  const wakeCalls: SleepHandoffRef[] = [];
  const prompts: string[] = [];
  const sup = createRemoteControlSupervisor({
    config,
    log,
    spawnImpl: () => {
      throw new Error("端末の道の起動はしない");
    },
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  // fb.real = 本物の Resessioner（代替の本文の生成・保存・取り出し）を通す。mgr は後で作るので、呼ばれる時に参照する
  const saveBodies = new Map<string, string>();
  const real = fb.real
    ? createResessioner({
        info: (nm) => mgr.list().find((x) => x.name === nm),
        restartFresh: async () => undefined,
        saveToMemory: async (_s, h) => (saveBodies.set(h.id, h.body), "memory"),
        readFromMemory: async (_s, id) => (saveBodies.has(id) ? { body: saveBodies.get(id)! } : "missing"),
        core: { push: () => undefined, input: () => true },
        dir: join(dir, "handoffs"),
        log,
        sleepNow: async (nm, ref) => (fb.sleepReal ? mgr.sleep(nm, ref ? { handoff: ref } : undefined) : undefined),
        fallbackEvents: () => [ev({ kind: "user_message", text: "直前の依頼: 設定を直す", from: { kind: "user" }, queued: false })],
      })
    : undefined;
  const mgr: SessionManager = createSessionManager({
    config,
    supervisor: sup,
    events: createEventHub(),
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log,
    waitMs: 0,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: join(dir, "argv.json") } },
    // この file は代替の引継ぎだけを見る。記録は repository の無い形なので、そのままだと既存の session の移行（#228。引継ぎつきの起床で起点を替え、指示に後始末の文を足す）が重なる。
    // 移行は project-repo-migrate.test.ts で見るので、ここでは置き場を用意させない（どの記録も blocked = 旧い配置のまま）
    repoLayout: { exists: async () => false, initLocal: async () => { throw new Error("この test では移行しない"); } } as never,
    namedAgentInfo: (id: string) => (id === "a-cx" ? { kind: "codex", name: "work-codex", isDefault: false } : id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null),
    namedLaunch: () => undefined,
    fallbackHandoff: async (name: string, reason: string) => {
      if (fb.real) return real!.makeFallbackHandoff(name, reason);
      fbCalls.push(`${name}:${reason}`);
      if (fb.fail) throw new Error("保存できない");
      return { id: `fb-${fbCalls.length}`, stored: "file", fallback: true } as SleepHandoffRef;
    },
    wakeStartup: async (n: string, h: SleepHandoffRef) => {
      if (fb.real) {
        const made = await real!.prepareWake(n, h);
        prompts.push(made.prompt);
        return made;
      }
      wakeCalls.push(h);
      return { prompt: "P", settle: async () => undefined };
    },
  } as unknown as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const x of mgr.list()) await mgr.stop(x.name).catch(() => {});
    await sup.shutdown();
  });
  const rec = (name: string, x: object = {}) => ({ name, path: join(dir, "ws", name), permissionMode: "auto", conversation: true, createdAt: "2026-01-01T00:00:00Z", ...x });
  const saved = async (f: string): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, f), "utf8")) as SavedSession[];
  /** 記録を置く。codex の記録（cx）が在る時だけ restore が codex を確かめるので、偽の codex を PATH に置く。 */
  const seed = async (recs: object[]): Promise<void> => {
    for (const r of recs) mkdirSync((r as { path: string }).path, { recursive: true });
    await writeFile(join(dir, "sessions.json"), JSON.stringify(recs));
    await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([{ ...rec("cx"), agent: "codex", sleeping: true }]));
    mkdirSync(join(dir, "ws", "cx"), { recursive: true });
  };
  return { dir, mgr, rec, saved, seed, fbCalls, wakeCalls, prompts, logs, real };
}
const withCodex = async <T>(dir: string, fn: () => Promise<T>): Promise<T> => {
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const old = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${old}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = old;
  }
};
const ack = { acknowledgeNewConversation: true, refusal: () => null };

test("止まっている session の種類替え: 代替の引継ぎを作ってから替える。止めた印と引継ぎ（sleepHandoff）が残り、会話の id は消える", async () => {
  const r = rig();
  await r.seed([r.rec("pm1")]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await r.mgr.stop("pm1");
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "stopped");
    const res = await r.mgr.setAgent("pm1", "a-cx", ack);
    assert.equal(res.changed, true);
    assert.equal(res.info.agent, "codex");
    // D149: 利用者が止めた session は止まったまま（眠りにしない）。引継ぎは残り、起こす釦（restartSession）が引継ぎで起こす
    assert.notEqual(res.info.sleeping, true);
  });
  assert.deepEqual(r.fbCalls, ["pm1:止まっている session の種類替え"]);
  const moved = (await r.saved("agent-sessions.json")).find((x) => x.name === "pm1")!;
  assert.equal(moved.agent, "codex");
  assert.equal(moved.conversationId, undefined);
  assert.equal(moved.sleeping, undefined);
  assert.equal(moved.userStopped, true);
  assert.deepEqual(moved.sleepHandoff, { id: "fb-1", stored: "file", fallback: true });
});

test("引継ぎの無い眠りの session の種類替えは代替を作る。通常の引継ぎが在る時は作らず、そのまま持ち越す", async () => {
  const a = rig();
  await a.seed([a.rec("pm1", { sleeping: true })]);
  await withCodex(a.dir, async () => {
    await a.mgr.restore();
    await a.mgr.setAgent("pm1", "a-cx", ack);
  });
  assert.equal(a.fbCalls.length, 1);
  assert.deepEqual((await a.saved("agent-sessions.json")).find((x) => x.name === "pm1")!.sleepHandoff, { id: "fb-1", stored: "file", fallback: true });

  const b = rig();
  await b.seed([b.rec("pm1", { sleeping: true, sleepHandoff: { id: "h1", stored: "file" } })]);
  await withCodex(b.dir, async () => {
    await b.mgr.restore();
    await b.mgr.setAgent("pm1", "a-cx", ack);
  });
  assert.deepEqual(b.fbCalls, [], "agent が書いた引継ぎが在るので代替は作らない");
  assert.deepEqual((await b.saved("agent-sessions.json")).find((x) => x.name === "pm1")!.sleepHandoff, { id: "h1", stored: "file" });
});

test("代替が作れない時は種類替えをしない（記録・agent は変わらない）", async () => {
  const r = rig({ fail: true });
  await r.seed([r.rec("pm1", { sleeping: true })]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    const before = await readFile(join(r.dir, "sessions.json"), "utf8");
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /代替の引継ぎを作れないので替えない: 保存できない/);
    assert.equal(await readFile(join(r.dir, "sessions.json"), "utf8"), before);
    assert.equal(r.mgr.list().find((s) => s.name === "pm1")!.agent, "claude");
  });
});

test("D141: 動いている session の種類替えは眠りを経ず、代替の引継ぎを起動の指示で渡して新しいエージェントで起こし直す", async () => {
  const r = rig();
  await r.seed([r.rec("pm1")]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    // この rig の偽 codex は版を答えるだけで起動できない。起動に失敗すれば元の agent に戻る（引継ぎの指示は新しい agent の起動へ渡している）
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /入れ替えた agent で起動できない（元に戻した）/);
    assert.deepEqual(r.fbCalls, ["pm1:動いている session の種類替え"], "眠りを経ず、断られず、代替の引継ぎを作った");
    assert.deepEqual(r.wakeCalls, [{ id: "fb-1", stored: "file", fallback: true }], "引継ぎは起動の指示で渡る");
    const rec = (await r.saved("agent-sessions.json").catch(() => [])).concat(await r.saved("sessions.json")).find((x) => x.name === "pm1")!;
    assert.equal(rec.agent, undefined);
    assert.equal(rec.sleeping, undefined);
    // 巻き戻しの起動は、live の会話の id（偽の claude の init が答える s1）で元の会話を resume する（新しい会話にしない）
    const argv = (JSON.parse(await readFile(join(r.dir, "argv.json"), "utf8")) as { argv: string[] }).argv;
    assert.equal(argv[argv.indexOf("--resume") + 1], "s1", `元の会話の id で resume（${argv.join(" ")}）`);
  });
});

test("D141: 動いている session の種類替えで代替の引継ぎを作れなければ、替えない（記録は変わらない）", async () => {
  const r = rig({ fail: true });
  await r.seed([r.rec("pm1")]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /代替の引継ぎを作れないので替えない/);
    assert.equal(r.mgr.list().find((x) => x.name === "pm1")!.agent, "claude");
  });
});

test("引継ぎ無し・会話の id 無しで起こす時は、何も渡さず起こさず、代替の引継ぎを渡す。会話の id が在る眠り・通常の引継ぎが在る眠りは今までどおり", async () => {
  const r = rig();
  await r.seed([r.rec("pm1", { sleeping: true }), r.rec("keep", { sleeping: true, conversationId: "c-1" }), r.rec("norm", { sleeping: true, sleepHandoff: { id: "h1", stored: "file" } })]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await r.mgr.wake("pm1");
  });
  assert.deepEqual(r.fbCalls, ["pm1:引継ぎ無しで起こす"]);
  assert.deepEqual(r.wakeCalls, [{ id: "fb-1", stored: "file", fallback: true }], "起床の指示は代替の引継ぎ（fallback の印つき）で作る");
  await r.mgr.wake("keep");
  assert.deepEqual(r.fbCalls, ["pm1:引継ぎ無しで起こす"], "会話の id が在れば元の会話を続ける");
  assert.equal(r.wakeCalls.length, 1);
  await r.mgr.wake("norm");
  assert.equal(r.fbCalls.length, 1);
  assert.deepEqual(r.wakeCalls.at(-1), { id: "h1", stored: "file" });
});

test("通し（本物の Resessioner）: 引継ぎ無しの眠りを起こすと、代替の本文が保存され、最初の発言として渡る（先頭の形は通常と同じ。代替の旨の 1 文と履歴が入る）", async () => {
  const r = rig({ real: true });
  await r.seed([r.rec("pm1", { sleeping: true })]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await r.mgr.wake("pm1");
  });
  assert.equal(r.prompts.length, 1);
  const p = r.prompts[0]!;
  assert.ok(p.startsWith("[bantou] スリープから起こした（新しい会話。以前のやり取りは画面の上に表示だけ残っている）。"));
  assert.ok(p.includes(FALLBACK_WAKE_NOTE));
  assert.ok(p.includes(FALLBACK_HANDOFF_MARK));
  assert.ok(p.includes("作った理由: 引継ぎ無しで起こす") && p.includes("直前の依頼: 設定を直す") && p.includes("session: pm1"));
  assert.ok(p.includes("--- 引継ぎ ---") && p.endsWith("--- ここまで ---"));
});

test("通し（本物の Resessioner）: 止まっている session を種類替えすると、本物の Resessioner で作った代替の参照が眠りの記録に残る（起こすまで渡さない）", async () => {
  const r = rig({ real: true });
  await r.seed([r.rec("pm1")]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await r.mgr.stop("pm1");
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "stopped");
    await r.mgr.setAgent("pm1", "a-cx", ack);
    assert.equal(r.prompts.length, 0, "替えただけでは起こさない");
  });
  const moved = (await r.saved("agent-sessions.json")).find((x) => x.name === "pm1")!;
  assert.equal(moved.sleepHandoff?.fallback, true);
  assert.ok(moved.sleepHandoff!.id.length > 0);
});

// ---- 4. 上限到達・認証切れ（turn が error / aborted で終わる）・M1・M2・M3 ----

/** claude の hook の経路（eventsFromHook）で作った、本物の形の turn の事象。 */
const hook = (name: string, extra: Record<string, unknown> = {}): AgentEvent[] => eventsFromHook({ hook_event_name: name, ...extra }, () => 1000);
const claudeAskTurn = (): AgentEvent[] => hook("UserPromptSubmit", { prompt: sleepAskText() });
const claudeLimitEnd = (): AgentEvent[] => hook("StopFailure", { error: "rate_limit" });

test("B1 claude の hook の経路: 依頼の turn が StopFailure（error）で終わったら、代替で眠らせる。印は外れ、失敗の知らせは出ない", async () => {
  const u = unit({ agent: "claude" }, { events: [ev({ kind: "notice", level: "error", code: "rate_limit", text: "上限" })] });
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", claudeAskTurn());
  assert.ok(claudeLimitEnd().some((e) => e.type === "turn-ended" && e.outcome === "error"), "hook が作る形は outcome error");
  u.res.onEvents("pm1", claudeLimitEnd());
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
  assert.ok(u.saved[0]!.body.includes("rate_limit: 上限"));
  assert.deepEqual(u.failures, []);
  assert.equal(u.res.pending("pm1"), false);
  assert.ok(u.logs.some((l) => l.includes("error で終わった（rate_limit）")));
});

test("B1 codex の経路: 依頼の turn が error・aborted で終わった時も代替で眠らせる", async () => {
  for (const outcome of ["error", "aborted"] as const) {
    const u = unit({ agent: "codex" });
    await u.res.requestSleep("pm1");
    u.res.onEvents("pm1", [{ type: "turn-started", at: 1 }, { type: "user-message", at: 2, text: sleepAskText() }]);
    u.res.onEvents("pm1", [{ type: "turn-ended", at: 3, outcome, lastMessage: null, ...(outcome === "error" ? { errorKind: "usage_limit_exceeded", errorClass: "usage-limit" } : {}) } as AgentEvent]);
    await until(() => u.slept.length === 1);
    assert.equal(u.slept[0]!.fallback, true, outcome);
    assert.deepEqual(u.failures, []);
  }
});

test("B1 依頼の turn が始まる前に終わった別の turn の error では動かさない（prompted の前）", async () => {
  const u = unit({ agent: "claude" });
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", claudeLimitEnd());
  await sleep(30);
  assert.equal(u.slept.length, 0);
  assert.equal(u.res.pending("pm1"), true);
});

test("B1 依頼の turn が始まったまま 5 分経ったものも、期限で代替に回す", async () => {
  const u = unit({ agent: "claude" });
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", claudeAskTurn());
  u.state.clock += ASKING_STALE_MS - 1000;
  u.res.onEvents("pm1", []);
  await sleep(30);
  assert.equal(u.slept.length, 0, "期限の前は待つ");
  u.state.clock += 2000;
  u.res.onEvents("pm1", []);
  await until(() => u.slept.length === 1);
  assert.equal(u.slept[0]!.fallback, true);
  assert.ok(u.saved[0]!.body.includes("終わらないまま 5 分"));
  assert.deepEqual(u.failures, []);
});

test("M1 直近の turn が error で終わった session は、working / needs-input / remote 未完了でも断らず代替で眠らせる。種類替えの断りも外れる", async () => {
  for (const over of [{ activity: "working" }, { activity: "needs-input" }, { remote: { running: 1, waitingReply: 0 } }, { background: { subagents: 1, tasks: 0 } }] as Partial<SessionInfo>[]) {
    const u = unit({ agent: "claude", ...over });
    // 通常の動いている session は今までどおり断る
    await assert.rejects(u.res.requestSleep("pm1"), (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX));
    assert.notEqual(u.res.switchRefusal("pm1"), null);
    u.res.onEvents("pm1", claudeLimitEnd());
    assert.equal(u.res.switchRefusal("pm1"), null);
    const r = await u.res.requestSleep("pm1");
    assert.deepEqual({ sleeping: r.sleeping, pending: r.pending }, { sleeping: true, pending: false });
    assert.deepEqual(u.inputs, [], "依頼は貼らない");
    assert.equal(u.slept.length, 1);
    assert.equal(u.slept[0]!.fallback, true);
    assert.ok(u.saved[0]!.body.includes("rate_limit"));
  }
});

test("M1 error の後に新しい turn が始まった・正常に終わった session は通常の扱いに戻る。動いていない session は眠らせない", async () => {
  const u = unit({ agent: "claude", activity: "working" });
  u.res.onEvents("pm1", claudeLimitEnd());
  assert.equal(u.res.switchRefusal("pm1"), null);
  u.res.onEvents("pm1", hook("UserPromptSubmit", { prompt: "続き" }));
  assert.notEqual(u.res.switchRefusal("pm1"), null);
  await assert.rejects(u.res.requestSleep("pm1"), (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX));
  u.res.onEvents("pm1", claudeLimitEnd());
  u.res.onEvents("pm1", hook("Stop", { last_assistant_message: "done" }));
  assert.notEqual(u.res.switchRefusal("pm1"), null);
  const s = unit({ agent: "claude", state: "stopped" } as Partial<SessionInfo>);
  s.res.onEvents("pm1", claudeLimitEnd());
  await assert.rejects(s.res.requestSleep("pm1"), (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX));
  assert.equal(s.slept.length, 0);
});

test("M2 jai の即時スリープの二重実行: 保存の間の 2 回目は断り、代替は 1 本だけ保存・1 回だけ眠る", async () => {
  const u = unit({ agent: "jai" });
  const first = u.res.requestSleep("pm1");
  const second = u.res.requestSleep("pm1");
  await assert.rejects(second, (e: Error) => e.message.startsWith(SLEEP_REFUSED_PREFIX) && /代替の引継ぎで眠らせている途中/.test(e.message));
  const r = await first;
  assert.equal(r.sleeping, true);
  assert.equal(u.saved.length, 1);
  assert.equal(u.slept.length, 1);
});

test("M2 jai: 保存の間に session が眠った・別の印が付いた時は、その代替では眠らせない", async () => {
  let u!: ReturnType<typeof unit>;
  u = unit({ agent: "jai" }, { onSave: () => void (u.state.info = { ...u.state.info, sleeping: true } as SessionInfo) });
  const r = await u.res.requestSleep("pm1");
  assert.equal(u.slept.length, 0);
  assert.equal(r.sleeping, true, "眠っているので結果は眠り");
  assert.equal(u.saved.length, 1, "保存した物は使われないまま残る");
});

test("M3 期限切れの代替の保存の間に遅れた通常の引継ぎが届けば、通常が勝つ（代替では眠らせない。通常の引継ぎで眠る）", async () => {
  let u!: ReturnType<typeof unit>;
  let req: Promise<unknown> | undefined;
  let fired = false;
  u = unit({ agent: "claude" }, { onSave: () => {
    if (fired) return;
    fired = true;
    req = u.res.request("pm1", "通常の引継ぎ").catch((e) => e);
  } });
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", claudeAskTurn());
  u.state.clock += ASKING_STALE_MS + 1;
  u.res.onEvents("pm1", []);
  await until(() => req !== undefined);
  const got = (await req) as { accepted?: boolean };
  assert.equal(got.accepted, true, "通常の引継ぎは受理される");
  await sleep(30);
  assert.equal(u.slept.length, 0, "turn の終わりまでは眠らない（代替では眠らない）");
  u.res.onEvents("pm1", hook("Stop", { last_assistant_message: "眠る" }));
  await until(() => u.slept.length === 1);
  assert.notEqual(u.slept[0]!.fallback, true);
  assert.equal(u.slept[0]!.id, (got as { handoff_id: string }).handoff_id);
  assert.deepEqual(u.failures, []);
});

test("M3 代替が先に眠った後に遅れて届いた通常の引継ぎは断る（眠りは代替のまま。上書きしない）", async () => {
  const u = unit({ agent: "claude" });
  await u.res.requestSleep("pm1");
  u.res.onEvents("pm1", claudeAskTurn());
  u.state.clock += ASKING_STALE_MS + 1;
  u.res.onEvents("pm1", []);
  await until(() => u.slept.length === 1);
  await assert.rejects(u.res.request("pm1", "遅れた引継ぎ"), /動いていない/);
  assert.equal(u.slept.length, 1);
  assert.equal(u.slept[0]!.fallback, true);
});

test("N1 wake: 代替を作れなくても起こす（代替なし・参照なし）。作れた時は参照が記録に残る", async () => {
  const bad = rig({ fail: true });
  await bad.seed([bad.rec("pm1", { sleeping: true })]);
  await withCodex(bad.dir, async () => {
    await bad.mgr.restore();
    const info = await bad.mgr.wake("pm1");
    assert.equal(info.sleeping, false);
  });
  assert.equal(bad.fbCalls.length, 1);
  assert.deepEqual(bad.wakeCalls, [], "代替が無いので引継ぎの指示は作らない");
  assert.ok(bad.logs.some((l) => l.includes("代替の引継ぎを作れない（引継ぎ無しで起こす）: pm1 保存できない")));
  assert.equal((await bad.saved("sessions.json")).find((x) => x.name === "pm1")!.sleepHandoff, undefined);
  const ok = rig();
  await ok.seed([ok.rec("pm1", { sleeping: true })]);
  await withCodex(ok.dir, async () => {
    await ok.mgr.restore();
    await ok.mgr.wake("pm1");
  });
  assert.deepEqual((await ok.saved("sessions.json")).find((x) => x.name === "pm1")!.sleepHandoff, { id: "fb-1", stored: "file", fallback: true }, "渡し終えるまで参照は記録に残る");
});

test("通し（偽の agent の session + 本物の Resessioner）: 上限で turn が error になった動いている session を代替で眠らせ、種類替えして起こすと代替の引継ぎが渡る", async () => {
  const r = rig({ real: true, sleepReal: true });
  await r.seed([r.rec("pm1")]);
  await withCodex(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    const res = r.real!;
    await res.requestSleep("pm1");
    res.onEvents("pm1", claudeAskTurn());
    res.onEvents("pm1", claudeLimitEnd());
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.sleeping === true);
    assert.equal(r.mgr.list().find((x) => x.name === "pm1")!.state, "stopped");
    const rec1 = (await r.saved("sessions.json")).find((x) => x.name === "pm1")!;
    assert.equal(rec1.sleepHandoff?.fallback, true);
    // 眠った後の種類替え（agent が書いた引継ぎの代わりに代替が付いている。作り直さない）
    await r.mgr.setAgent("pm1", "a-cx", ack);
    const moved = (await r.saved("agent-sessions.json")).find((x) => x.name === "pm1")!;
    assert.equal(moved.agent, "codex");
    assert.equal(moved.sleepHandoff?.id, rec1.sleepHandoff!.id);
    assert.equal(moved.sleeping, true);
  });
});
