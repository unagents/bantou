// codex の session への操作（スリープ・リセッションの依頼の文・改名・停止の印）の競合。順番を強制する単体の test。
import assert from "node:assert/strict";
import { test } from "node:test";
import { createNoticeDelivery, type Probe } from "../src/notice-delivery.js";
import type { NoticeResult } from "../src/agents/types.js";

const S = "s";
const idleProbe = (o: Partial<Probe> = {}): Probe => ({ running: true, state: "idle", conversationId: "c0", afterAbort: false, firstTurnStarted: true, ready: true, ...o }) as Probe;

function rig(opts: { timerMs?: number } = {}) {
  let t = 1_000;
  let probe: Probe = idleProbe();
  const sent: string[] = [];
  let reply: NoticeResult = { queued: true } as NoticeResult;
  const d = createNoticeDelivery({
    enqueue: async (_s, text) => { sent.push(text); return reply; },
    probe: () => probe,
    hasNotice: async () => false,
    log: () => {},
    now: () => t,
    timerMs: opts.timerMs ?? 0,
  });
  return { d, sent, setProbe: (p: Probe) => { probe = p; }, setReply: (r: NoticeResult) => { reply = r; }, tick: (ms: number) => { t += ms; } };
}
const until = async (f: () => boolean): Promise<void> => { await waitUntil(`条件 ${f.toString().slice(0, 120)}`, f); };

test("1. 起動の指示の turn の途中（busyStartup）の依頼は保たれ、timer だけで満ちた時に渡る（poke を待たない）", async () => {
  const r = rig({ timerMs: 20 });
  r.setProbe(idleProbe({ busyStartup: true }));
  let dropped = "";
  r.d.submit(S, { from: "bantou", text: "ASK" }, { transient: true, onDropped: (x) => (dropped = x) });
  await new Promise((x) => setTimeout(x, 80));
  assert.deepEqual(r.sent, []);
  assert.equal(r.d.hasUnits(S), true, "依頼は保たれている（数には出ない）");
  assert.equal(r.d.pendingCount(S), 0);
  r.setProbe(idleProbe());
  await until(() => r.sent.length > 0);
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0].includes("ASK"));
  assert.equal(dropped, "");
  assert.equal(r.d.hasUnits(S), false);
});

test("1. 書きかけ（user-draft）・許可待ち（awaiting-user）は、すぐ理由を返して外す", async () => {
  for (const reason of ["user-draft", "awaiting-user"]) {
    const r = rig();
    r.setReply({ queued: false, reason } as NoticeResult);
    const got: string[] = [];
    r.d.submit(S, { from: "bantou", text: "ASK" }, { transient: true, onDropped: (x) => got.push(x) });
    await r.d.poke(S);
    assert.deepEqual(got, [reason]);
    assert.equal(r.d.hasUnits(S), false);
  }
});

test("1. 入れる直前に変わった（changed-before-enter）は保って渡し直す", async () => {
  const r = rig();
  r.setReply({ queued: false, reason: "changed-before-enter" } as NoticeResult);
  const got: string[] = [];
  r.d.submit(S, { from: "bantou", text: "ASK" }, { transient: true, onDropped: (x) => got.push(x) });
  await r.d.poke(S);
  assert.deepEqual(got, []);
  assert.equal(r.d.hasUnits(S), true);
  r.setReply({ queued: true } as NoticeResult);
  await r.d.poke(S);
  assert.equal(r.sent.length, 2);
  assert.equal(r.d.hasUnits(S), false);
});

test("1. 上限（ttl）を過ぎたら外して理由を返す", async () => {
  const r = rig();
  r.setProbe(idleProbe({ busyStartup: true }));
  const got: string[] = [];
  r.d.submit(S, { from: "bantou", text: "ASK" }, { transient: true, ttlMs: 60_000, onDropped: (x) => got.push(x) });
  await r.d.poke(S);
  assert.deepEqual(got, []);
  r.tick(61_000);
  await r.d.poke(S);
  assert.equal(got.length, 1);
  assert.equal(r.d.hasUnits(S), false);
});

test("2. setStopping(false) は、無い session の slot を作らない（消した・改名した名前に残骸を作らない）", () => {
  const r = rig();
  r.d.setStopping("gone", false);
  assert.equal(r.d.hasUnits("gone"), false);
  r.d.setStopping("gone", true);
  r.d.submit("gone", { from: "p", text: "X" });
  assert.equal(r.d.pendingCount("gone"), 1);
});

// ---- sessions 側（偽の supervisor・codex の記録） ----
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { fileURLToPath } from "node:url";
import { startCodexAppServer } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore } from "../src/store.js";
import { waitUntil } from "./helpers/wait-until.js";

// codex の session は常に会話の道（app-server）。偽の app-server（initialize → thread/start 等に応える）を実行 file にする
const FAKE_CODEX_APP_SERVER = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
let dir: string;
let savedPath: string | undefined;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(process.cwd(), ".test-tmp-op-races-"));
  // PATH 上の偽の codex（確かめが --version を呼ぶだけ）
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), "#!/bin/sh\necho 'codex-cli 9.9.9'\n", { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${savedPath ?? ""}`;
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const s of m.list()) await m.stop(s.name).catch(() => {});
  process.env.PATH = savedPath;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function smgr(idWaitMs = 3_000) {
  const map = new Map<string, RcStatus & { conversationId?: string }>();
  // 会話の道の起動（app-server の thread/start・thread/resume）の記録。端末の道の supervisor.start は通らない
  const starts: { conversationId?: string; resume: boolean }[] = [];
  let firstTurnStarted = false;
  const trace: string[] = [];
  let startedN = 0;
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const sup = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string, o?: { resume?: boolean; conversationId?: string }) => {
      const s = map.get(n)!;
      s.state = "connected"; s.pid = 1; s.startedAt = `t${++startedN}`; s.startSeq = (s.startSeq ?? 0) + 1;
      return { ...s };
    },
    stop: async (n: string) => { const s = map.get(n)!; s.state = "stopped"; return { ...s }; },
    setInstructions: () => {}, setAddDirs: () => {}, setOutputStyle: () => {}, setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
    noticeProbe: () => ({ running: true, afterAbort: false, firstTurnStarted, busyStartup: false, ready: true }),
  } as unknown as RemoteControlSupervisor;
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({
    config, supervisor: sup, store, agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}), log: () => {}, waitMs: 0, conversationIdWaitMs: idWaitMs, conversation: {
      codexPath: process.execPath,
      codexPrefixArgs: [FAKE_CODEX_APP_SERVER],
      codexDriverFactory: (o) => {
        const d = startCodexAppServer(o);
        const ts = d.threadStart.bind(d), tr = d.threadResume.bind(d);
        d.threadStart = (p) => { starts.push({ resume: false }); return ts(p); };
        d.threadResume = (p) => { starts.push({ resume: true, conversationId: p.threadId }); return tr(p); };
        return d;
      },
    }, 
    onStopping: (n, v) => void trace.push(`${n}:${v}`),
  });
  mgrs.push(mgr);
  return { mgr, map, starts, trace, setFirstTurn: (v: boolean) => { firstTurnStarted = v; } };
}

test("3. 最初の turn が始まっていて id が未着の改名: id を待ってから止め、前の会話で起きる", async () => {
  const t = smgr();
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  t.setFirstTurn(true);
  // 会話の道では id は thread/start の応答で決まる（fake の thread は th-1）。改名はその id を待ってから、その id で resume する
  await t.mgr.update({ name: "a", newName: "b" });
  const last = t.starts[t.starts.length - 1];
  assert.ok(t.mgr.list().some((x) => x.name === "b"));
  assert.equal(last.resume, true);
  assert.equal(last.conversationId, "th-1");
});

test("3. 最初の turn がまだなら待たずに進む（新しい会話でよい）", async () => {
  const t = smgr(5_000);
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  const t0 = Date.now();
  await t.mgr.update({ name: "a", newName: "b" });
  assert.ok(Date.now() - t0 < 1_000);
  // 会話の道では id は thread/start の時に決まる（fake の thread は th-1）ので、待たずに、その会話で起きる
  assert.equal(t.starts[t.starts.length - 1].conversationId, "th-1");
});

test("3. id が来ないまま上限を過ぎたら、そのまま進む", async () => {
  const t = smgr(200);
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  t.setFirstTurn(true);
  await t.mgr.update({ name: "a", newName: "b" });
  assert.ok(t.mgr.list().some((x) => x.name === "b"));
  assert.ok(t.starts.length >= 2, "改名で起こし直した");
});

test("5. 改名の列に並んだ noteConversation は、新しい名前の記録へ入る（捨てない）", async () => {
  const t = smgr();
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  const ren = t.mgr.update({ name: "a", newName: "b" });
  const note = t.mgr.noteConversation("a", "conv-9"); // 改名の後ろに並ぶ
  await Promise.all([ren, note]);
  // 記録は新しい名前の物に入る（古い名前の記録は無い）。起こし直した会話の id は thread/start の id（th-1）で、note の id は記録に残る
  const saved = JSON.parse(await readFile(join(dir, "agent-sessions.json"), "utf8")) as { name: string; conversationId?: string }[];
  assert.equal(saved.some((x) => x.name === "a"), false);
  assert.equal(saved.find((x) => x.name === "b")?.conversationId, "conv-9");
});

test("2. 改名の成功・失敗のどちらでも、停止の印は両方の名前で戻る", async () => {
  const t = smgr();
  await t.mgr.create({ name: "a", path: join(dir, "p"), agent: "codex" } as never);
  await t.mgr.update({ name: "a", newName: "b" });
  assert.deepEqual(t.trace.slice(-3), ["a:true", "a:false", "b:false"]);
});

test("段1. 中断の後の nudge は 1 回だけ。待機中が続いた時だけ送り直す", async () => {
  const { NUDGE_TEXT } = await import("../src/notice-delivery.js");
  const r = rig();
  r.d.submit(S, { from: "p", text: "N1" });
  r.setProbe(idleProbe());
  await r.d.poke(S);
  assert.equal(r.sent.length, 1, "知らせは queue で渡る");
  r.setProbe(idleProbe({ afterAbort: true }));
  await r.d.poke(S);
  await r.d.poke(S);
  assert.equal(r.sent.filter((x) => x === NUDGE_TEXT).length, 1);
  r.tick(16_000);
  await r.d.poke(S);
  await r.d.poke(S);
  assert.equal(r.sent.filter((x) => x === NUDGE_TEXT).length, 2);
});
