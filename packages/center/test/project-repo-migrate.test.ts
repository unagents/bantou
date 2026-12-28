/**
 * 既存の session を新しい配置（<path>/repo）へ移す（#228。docs/design/project-repository.md の 5 節・D1・D11・D12）。
 * 会話の道の session を、daemon.ts と同じ組み立て（sessions・resession・AgentEvent の配り・移行の依頼の出し手）と偽の claude・偽の codex で通す。
 * git は本物（通信はしない）。本物の claude・codex は起こさない。
 * 端末の道（TUI）の通しは無い: 今の center は、復帰で起こす claude・codex の session を全部会話の道へ引き継ぐ（E1）。端末へ貼る依頼の口は Resessioner の単体で見る。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { graphql } from "graphql";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import type { AgentEvent } from "../src/agents/types.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { buildSchema } from "../src/graphql/schema.js";
import { FALLBACK_WAKE_NOTE } from "../src/handoff-fallback.js";
import { createInputLock } from "../src/input-lock.js";
import { RepoError, type RepoLayout } from "../src/project-repo/contract.js";
import { createRepoLayout } from "../src/project-repo/layout.js";
import { createMigrationTrigger, MIGRATION_ASK_MARK, MIGRATION_REASK_MS, migrationAskText, migrationNoteText, prepareRepositoryMigration } from "../src/project-repo/migrate.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createResessioner, type ResessionDeps } from "../src/resession.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import type { SavedSession, SessionInfo, SessionManager } from "../src/sessions.js";
import { createStartupInput, type StartupRun } from "../src/startup-input.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "center-prj-migrate-")));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
const oldPath = process.env.PATH;
before(() => {
  // codex の確かめ（probeAgents）に版を答えるだけの偽物
  mkdirSync(join(ROOT, "bin"), { recursive: true });
  writeFileSync(join(ROOT, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  process.env.PATH = `${join(ROOT, "bin")}:${oldPath}`;
});
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  process.env.PATH = oldPath;
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 10000, what = "") => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timeout ${what}`);
    await sleep(10);
  }
};
const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENT, GIT_TERMINAL_PROMPT: "0" }, stdio: ["pipe", "pipe", "pipe"] }).trim();
const commits = (path: string): number => Number(git(join(path, "repo"), ["--git-dir=.bare", "rev-list", "--count", "main"]));
const real = createRepoLayout();
const REPO = { layout: 1, ref: { kind: "local" } };
const HANDOFF = "仕掛かり: 移行の test。次の一手: 起こしてから続き。秘密の語 zq-migrate-body";
/** 遅い turn にする発言の印（偽の claude の FAKE_SLOW_MARK。移行の依頼の文にも含まれる）。 */
const SLOW = "の依頼";

/** この仕組みの前の session の記録（repository が無い）。 */
const legacy = (name: string, path: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name, conversation: true, path, permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z", ...extra });

/** TUI の supervisor の偽物（会話の session では start を呼ばれない。起点の差し替え setCwd を控える）。 */
function fakeTui() {
  const map = new Map<string, RcStatus>();
  const cwdSet: [string, string | undefined][] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const base = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => ({ ...map.get(n)! }),
    stop: async (n: string) => ({ ...map.get(n) }),
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
    setCwd: (n: string, cwd: string | undefined) => void cwdSet.push([n, cwd]),
  } as Record<string | symbol, unknown>;
  // 他の口（setInstructions・setAgent 等）は何もしない
  const sup = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  return { sup, cwdSet, map };
}

let n = 0;
const newDir = (): string => {
  const d = join(ROOT, `r${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

interface RigOpts {
  /** 同じ dir を渡すと、同じ記録の file で起動し直した center になる。 */
  dir: string;
  records?: Record<string, unknown>[];
  agentRecords?: Record<string, unknown>[];
  repoLayout?: RepoLayout;
  /** codex の会話の session も使う（agent-sessions.json・偽の codex）。 */
  codex?: boolean;
  /** 引継ぎの無い session に center が作る代替（resession.makeFallbackHandoff）を配線する。 */
  fallback?: boolean;
  /** center の起動で 1 件の置き場の用意を待つ上限。 */
  prepareTimeoutMs?: number;
  /** 設定で移行を止める（migrateSessions: false）。 */
  noMigrate?: boolean;
}
function rig(o: RigOpts) {
  const { dir } = o;
  if (o.records) writeFileSync(join(dir, "sessions.json"), JSON.stringify(o.records));
  if (o.agentRecords) writeFileSync(join(dir, "agent-sessions.json"), JSON.stringify(o.agentRecords));
  const userOut = join(dir, "user.jsonl");
  const failFile = join(dir, "fail");
  const launches = join(dir, "launches.jsonl");
  const codexCwds = join(dir, "codex-cwds.log");
  // 偽の codex の前に、起きた作業 dir を書く 1 枚を挟む
  const codexWrap = join(dir, "codex-wrap.mjs");
  writeFileSync(codexWrap, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(codexCwds)}, process.cwd() + "\\n");\nawait import(${JSON.stringify(FAKE_CODEX)});\n`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, ...(o.noMigrate ? { migrateSessions: false } : {}) }, join(dir, "c.json"));
  const tui = fakeTui();
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const inputLock = createInputLock({ log, onUnlocked: (name, reason) => startup.onUnlocked(name, reason) });
  const startup = createStartupInput({ lock: inputLock, log });
  const agentEvents = createAgentEventHub();
  const activity = createSessionActivityTracker();
  const remote = { running: 0, waitingReply: 0 };
  /** wakeStartup に渡った引継ぎの参照。 */
  const wakeRefs: unknown[] = [];
  let mgr: SessionManager;
  const resession = createResessioner({
    info: (name) => mgr.list().find((y) => y.name === name),
    restartFresh: (name, st) => mgr.restartFresh(name, st),
    sleepNow: (name, ref) => mgr.sleep(name, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (name, id) => mgr.clearSleepHandoff(name, id),
    saveToMemory: async () => "none",
    readFromMemory: async () => "none",
    core: { push: () => true, input: () => true },
    startupPending: (name) => startup.pending(name),
    conversation: (name) => mgr.isConversationSession?.(name) === true,
    conversationSend: async (name, text) => (await mgr.conversationSend?.(name, text)) === true,
    conversationBlock: (name) => mgr.conversationBlock?.(name) ?? null,
    dir: join(dir, "handoffs"),
    log,
  });
  mgr = createSessionManager({
    config,
    supervisor: tui.sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    ...(o.codex ? { agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}), namedAgentInfo: (id: string) => (id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null) } : {}),
    centerStore: createJsonObjectStore(join(dir, "center-settings.json"), () => {}),
    log,
    waitMs: 0,
    startup,
    inputLocked: inputLock.isLocked,
    activity: (name, startedAt, running) => activity.get(name, startedAt, running),
    remote: () => ({ ...remote }),
    wakeStartup: (name, h) => (wakeRefs.push(h), resession.prepareWake(name, h)),
    onConversationAgentEvents: (name, evs) => agentEvents.publish(name, evs),
    ...(o.repoLayout ? { repoLayout: o.repoLayout } : {}),
    ...(o.fallback ? { fallbackHandoff: (name: string, reason: string) => resession.makeFallbackHandoff(name, reason) } : {}),
    ...(o.prepareTimeoutMs !== undefined ? { repoMigrationTimeoutMs: o.prepareTimeoutMs } : {}),
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], ...(o.codex ? { codexPath: process.execPath, codexPrefixArgs: [codexWrap] } : {}), env: { FAKE_USER_OUT: userOut, FAKE_FAIL_FILE: failFile, FAKE_ARGV_LOG: launches, FAKE_SLOW_MARK: SLOW, FAKE_SLOW_MS: "500" } },
  } as Parameters<typeof createSessionManager>[0]);
  // daemon.ts と同じ順: 作業状態 → リセッション → 移行の依頼
  agentEvents.subscribe((name, evs) => {
    const s = mgr.list().find((x) => x.name === name);
    if (s) activity.applyEvents(name, evs, s.startedAt);
  });
  agentEvents.subscribe((name, evs) => resession.onEvents(name, evs));
  const trigger = createMigrationTrigger({ state: (name) => mgr.list().find((x) => x.name === name)?.repositoryMigration?.state, request: (name, x) => resession.requestMigration(name, x), log });
  agentEvents.subscribe((name, evs) => trigger.onEvents(name, evs));
  const close = async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
    await mgr.flushPersists(2000).catch(() => {});
  };
  cleanups.push(close);
  const users = (): string[] =>
    existsSync(userOut)
      ? readFileSync(userOut, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { message: { content: unknown } }).map((u) => (typeof u.message.content === "string" ? u.message.content : JSON.stringify(u.message.content)))
      : [];
  /** 偽の claude が起きた時の作業 dir と引数（起動の順）。 */
  const started = (): { cwd: string; argv: string[] }[] => (existsSync(launches) ? readFileSync(launches, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { cwd: string; argv: string[] }) : []);
  const cwds = (): string[] => started().map((s) => s.cwd);
  const codexStarted = (): string[] => (existsSync(codexCwds) ? readFileSync(codexCwds, "utf8").trim().split("\n").filter(Boolean) : []);
  const info = (name: string) => mgr.list().find((x) => x.name === name)!;
  const saved = (name: string): (SavedSession & Record<string, unknown>) | undefined =>
    ["sessions.json", "agent-sessions.json"].flatMap((f) => (existsSync(join(dir, f)) ? (JSON.parse(readFileSync(join(dir, f), "utf8")) as (SavedSession & Record<string, unknown>)[]) : [])).find((s) => s.name === name);
  const events = (name: string) => mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? [];
  return { dir, mgr, resession, tui, users, started, cwds, codexStarted, info, saved, events, logs, failFile, remote, wakeRefs, close };
}
type Rig = ReturnType<typeof rig>;

/** 動いていて待機中（idle）になるまで待つ。 */
const ready = async (r: Rig, name: string) => {
  await until(() => r.info(name)?.state === "connected" && r.mgr.conversationInputLocked?.(name) === false && r.info(name).activity === "idle", 10000, `ready ${name}`);
};
/** file に保存した引継ぎ（resession.ts の HandoffRecord と同じ形）を置く。 */
const putHandoff = (dir: string, session: string, id: string, body = HANDOFF): void => {
  mkdirSync(join(dir, "handoffs"), { recursive: true });
  writeFileSync(join(dir, "handoffs", `${session}.json`), JSON.stringify({ id, session, at: "2026-01-01T00:00:00.000Z", stored: "file", body }));
};
/** 起点を替える起動の指示（resession が作る物と同じ形。settle は何もしない）。 */
const migratingRun = (prompt = "引継ぎ X"): StartupRun => ({ prompt, settle: () => {}, handoff: { id: "h-run-1", stored: "file", migration: true } });
/** 起きている session に遅い発言を入れ、その turn の中で agent が session_resession を呼ぶ（道具の呼びの代わり）。 */
const resessionInTurn = async (r: Rig, name: string, body = HANDOFF) => {
  await ready(r, name);
  const before = r.users().length;
  assert.equal(await r.mgr.conversationSend?.(name, `遅い作業${SLOW}`), true);
  await until(() => r.users().length > before && r.info(name).activity === "working", 10000, "working");
  return r.resession.request(name, body);
};

// ---- 置き場の用意（単体） ----

test("用意: repo が無ければ空のローカル git を置く（prepared）。path が無ければ作る。path の中の物には触らない", async () => {
  const path = join(newDir(), "proj");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "work.txt"), "w");
  assert.deepEqual(await prepareRepositoryMigration(path, real), { state: "prepared" });
  assert.equal(await real.exists(path), true);
  assert.equal(commits(path), 1);
  assert.equal(readFileSync(join(path, "work.txt"), "utf8"), "w");
  const missing = join(newDir(), "none", "proj");
  assert.deepEqual(await prepareRepositoryMigration(missing, real), { state: "prepared" });
  assert.equal(await real.exists(missing), true);
});

test("用意: path 自体が git の作業ツリーでも置ける。元のリポジトリは変えない（repo/ が未追跡で増えるだけ。履歴は移さない）", async () => {
  const path = join(newDir(), "proj");
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet", "-b", "main"]);
  writeFileSync(join(path, "a.txt"), "a");
  git(path, ["add", "a.txt"]);
  git(path, ["commit", "--quiet", "-m", "first"]);
  const head = git(path, ["rev-parse", "HEAD"]);
  assert.deepEqual(await prepareRepositoryMigration(path, real), { state: "prepared" });
  assert.equal(await real.exists(path), true);
  assert.equal(git(path, ["rev-parse", "HEAD"]), head);
  assert.equal(git(path, ["status", "--porcelain"]), "?? repo/");
  assert.equal(commits(path), 1, "新しい置き場は空の最初の commit だけ");
  assert.equal(git(join(path, "repo", "main"), ["rev-parse", "--show-toplevel"]), join(path, "repo", "main"));
});

test("用意: 版 1 の形で既に在る置き場はそのまま使う（作り直さない。中身が残る）", async () => {
  const path = join(newDir(), "proj");
  mkdirSync(path, { recursive: true });
  await real.initLocal(path);
  writeFileSync(join(path, "repo", "main", "kept.txt"), "k");
  let inits = 0;
  assert.deepEqual(await prepareRepositoryMigration(path, { exists: real.exists, initLocal: async (p) => void (inits++, await real.initLocal(p)) }), { state: "prepared" });
  assert.equal(inits, 0);
  assert.equal(commits(path), 1);
  assert.equal(readFileSync(join(path, "repo", "main", "kept.txt"), "utf8"), "k");
});

test("用意（D1）: repo という名前が在って版 1 の形でない時は、触らずに blocked（file・普通の dir・壊れた置き場）", async () => {
  const asFile = join(newDir(), "proj");
  mkdirSync(asFile, { recursive: true });
  writeFileSync(join(asFile, "repo"), "これは file");
  const r1 = await prepareRepositoryMigration(asFile, real);
  assert.equal(r1.state, "blocked");
  assert.ok(r1.reason?.includes(join(asFile, "repo")), r1.reason);
  assert.equal(readFileSync(join(asFile, "repo"), "utf8"), "これは file");
  const asDir = join(newDir(), "proj");
  mkdirSync(join(asDir, "repo", "src"), { recursive: true });
  writeFileSync(join(asDir, "repo", "src", "a.ts"), "x");
  assert.equal((await prepareRepositoryMigration(asDir, real)).state, "blocked");
  assert.equal(readFileSync(join(asDir, "repo", "src", "a.ts"), "utf8"), "x");
  assert.equal(existsSync(join(asDir, "repo", ".bare")), false);
  const broken = join(newDir(), "proj");
  mkdirSync(broken, { recursive: true });
  await real.initLocal(broken);
  rmSync(join(broken, "repo", ".git"));
  assert.equal((await prepareRepositoryMigration(broken, real)).state, "blocked");
  assert.equal(existsSync(join(broken, "repo", ".bare")), true, "壊れた置き場も消さない");
});

test("用意: git が無い・置き場を作れない時は投げずに blocked と理由。作りかけを残さない", async () => {
  const path = join(newDir(), "proj");
  mkdirSync(path, { recursive: true });
  const r = await prepareRepositoryMigration(path, createRepoLayout({ git: join(ROOT, "no-such-git") }));
  assert.equal(r.state, "blocked");
  assert.match(r.reason ?? "", /git を起こせない/);
  assert.equal(existsSync(join(path, "repo")), false);
  // path が file（dir を作れない）
  const file = join(newDir(), "not-a-dir");
  writeFileSync(file, "x");
  assert.equal((await prepareRepositoryMigration(file, real)).state, "blocked");
});

test("指示の文: 旧環境・新しい起点・main・center の持ち物・触らない物・残した物の報告が入る。依頼の文は 1 行で道具の名前が入る", () => {
  const note = migrationNoteText({ path: "/p/a" });
  for (const part of ["/p/a/repo", "/p/a/repo/main", "/p/a/conversation.lock", "/p/a/.claude/output-styles/bantou.md", ".bare", "/p/a/.git", "commit", "消さない", "利用者に報告", "移行の指示"]) assert.ok(note.includes(part), part);
  assert.ok(note.startsWith("--- 移行の指示") && note.endsWith("--- 移行の指示ここまで ---"));
  // 添付と発言の記録は <workspace>/<session> に在る。path がそこと同じ時だけ、center の持ち物として挙げる（違う時の path/attachments は利用者の物）
  assert.equal(note.includes("/p/a/attachments") || note.includes("sent-messages.jsonl"), false);
  assert.equal(migrationNoteText({ path: "/p/a", sessionDir: "/ws/a" }), note);
  const same = migrationNoteText({ path: "/p/a", sessionDir: "/p/a/" });
  assert.ok(same.includes("/p/a/attachments") && same.includes("/p/a/sent-messages.jsonl"));
  const ask = migrationAskText("/p/a");
  assert.ok(ask.startsWith(MIGRATION_ASK_MARK));
  assert.equal(ask.includes("\n"), false);
  assert.ok(ask.includes("/p/a/repo") && ask.includes("mcp__bantou__session_resession"));
});

// ---- 依頼の出し手（単体） ----

test("依頼の出し手: prepared の session に、turn の終わり・待機中の event で 1 回だけ依頼する。断られた間は次の event でもう一度試し、入れた後は間を置く", async () => {
  const state: { v: "prepared" | "blocked" | null; ok: boolean; clock: number } = { v: "prepared", ok: false, clock: 1_000_000 };
  const calls: string[] = [];
  const logs: string[] = [];
  let dropped: (() => void) | undefined;
  const t = createMigrationTrigger({
    state: () => state.v,
    request: async (name, o) => {
      calls.push(name);
      dropped = o.onDropped;
      return state.ok ? { asked: true } : { asked: false, reason: "待機中でない" };
    },
    log: (m) => void logs.push(m),
    now: () => state.clock,
  });
  const end = [{ type: "turn-ended", outcome: "complete" }] as unknown as AgentEvent[];
  const idle = [{ type: "idle" }] as unknown as AgentEvent[];
  // turn の途中の event・error で終わった turn では試さない
  t.onEvents("a", [{ type: "turn-started" }] as unknown as AgentEvent[]);
  t.onEvents("a", [{ type: "turn-ended", outcome: "error" }] as unknown as AgentEvent[]);
  assert.deepEqual(calls, []);
  t.onEvents("a", end);
  await sleep(5);
  t.onEvents("a", idle);
  await sleep(5);
  assert.deepEqual(calls, ["a", "a"], "断られた間は event のたびに試す");
  assert.equal(logs.filter((l) => l.includes("見送り")).length, 1, "同じ理由は 1 回だけ log に出す");
  state.ok = true;
  t.onEvents("a", end);
  await sleep(5);
  t.onEvents("a", end);
  t.onEvents("a", idle);
  await sleep(5);
  assert.deepEqual(calls, ["a", "a", "a"], "入れた後は繰り返さない");
  state.clock += MIGRATION_REASK_MS - 1;
  t.onEvents("a", end);
  await sleep(5);
  assert.equal(calls.length, 3);
  state.clock += 1;
  t.onEvents("a", end);
  await sleep(5);
  assert.equal(calls.length, 4, "間を置いた後、まだ prepared ならもう一度入れる");
  // 渡らずに外れた依頼は、次の event で入れ直す
  dropped?.();
  t.onEvents("a", end);
  await sleep(5);
  assert.equal(calls.length, 5);
  // prepared でない session（移行済み・blocked・対象外）には依頼しない
  for (const v of [null, "blocked"] as const) {
    state.v = v;
    t.onEvents("b", end);
    await sleep(5);
  }
  assert.equal(calls.includes("b"), false);
});

// ---- Resessioner（単体。偽の info・保存・再起動） ----

function unit(over: { info?: Partial<SessionInfo>; notify?: ResessionDeps["notify"]; tempOpen?: () => boolean } = {}) {
  const dir = newDir();
  const base = { name: "pm1", path: "/p/pm1", state: "connected", sleeping: false, source: "session", activity: "idle", background: { subagents: 0, tasks: 0 }, backgroundKnown: true, remote: { running: 0, waitingReply: 0 }, agent: "claude", repositoryMigration: { state: "prepared" } } as unknown as SessionInfo;
  const state = { info: { ...base, ...(over.info ?? {}) } as SessionInfo };
  const inputs: string[] = [];
  const startups: StartupRun[] = [];
  const res = createResessioner({
    info: () => state.info,
    restartFresh: async (_n, startup) => void (startup && startups.push(startup)),
    saveToMemory: async () => "none",
    readFromMemory: async () => "none",
    core: { push: () => true, input: (_n, d) => (inputs.push(d.toString()), true) },
    dir: join(dir, "handoffs"),
    log: () => {},
    submitDelayMs: 1,
    defer: (fn) => fn(),
    sleepNow: async () => {},
    ...(over.notify ? { notify: over.notify } : {}),
    ...(over.tempOpen ? { tempOpen: over.tempOpen } : {}),
  });
  const turnEnd = (): void => res.onEvents("pm1", [{ type: "turn-ended", outcome: "complete" }] as unknown as AgentEvent[]);
  return { res, state, inputs, startups, turnEnd };
}

test("requestMigration: 待機中の session に、依頼の 1 行を貼って Enter を送る。作業中・入力待ち・未返答の worker・眠り・リセッションの途中は理由つきで入れない", async () => {
  const u = unit();
  assert.deepEqual(await u.res.requestMigration("pm1"), { asked: true });
  assert.equal(u.inputs.length, 2);
  assert.ok(u.inputs[0]!.startsWith(`\u001b[200~${MIGRATION_ASK_MARK}`) && u.inputs[0]!.includes("/p/pm1/repo") && u.inputs[0]!.endsWith("\u001b[201~"));
  assert.equal(u.inputs[1], "\r");
  const refused = async (info: Partial<SessionInfo>, re: RegExp) => {
    const x = unit({ info });
    const r = await x.res.requestMigration("pm1");
    assert.equal(r.asked, false);
    assert.match(r.reason ?? "", re);
    assert.deepEqual(x.inputs, []);
  };
  await refused({ activity: "working" }, /待機中でない/);
  await refused({ activity: "needs-input" }, /needs-input/);
  await refused({ remote: { running: 0, waitingReply: 1 } }, /worker_reply/);
  await refused({ remote: { running: 2, waitingReply: 0 } }, /remote の指示/);
  await refused({ background: { subagents: 1, tasks: 0 } }, /待機中でない/);
  await refused({ sleeping: true, state: "stopped" }, /動いていない/);
  await refused({ source: "config" }, /対象の session でない/);
  // 申告済み（turn の終わり待ち）の間は入れない
  const busy = unit({ info: { activity: "working" } });
  await busy.res.request("pm1", HANDOFF);
  busy.state.info = { ...busy.state.info, activity: "idle" } as SessionInfo;
  assert.match((await busy.res.requestMigration("pm1")).reason ?? "", /途中/);
});

test("requestMigration: 知らせを center が受ける部品（stand-in）は知らせの道で入れる（端末に貼らない）。渡らずに外れた事は onDropped で返る", async () => {
  const noticed: string[] = [];
  let drop: ((reason: string) => void) | undefined;
  const u = unit({ info: { capabilities: { messenger: "stand-in" } as never }, notify: (_n, text, o) => (noticed.push(text), (drop = o?.onDropped), true) });
  let dropped = 0;
  assert.deepEqual(await u.res.requestMigration("pm1", { onDropped: () => void dropped++ }), { asked: true });
  assert.equal(noticed.length, 1);
  assert.ok(noticed[0]!.startsWith(MIGRATION_ASK_MARK));
  assert.deepEqual(u.inputs, []);
  drop?.("書きかけ");
  assert.equal(dropped, 1);
});

test("リセッションの起動の指示: prepared の session は、引継ぎの後ろに旧環境の後始末の指示が付き、参照に migration が付く。prepared でなければ付かない", async () => {
  const u = unit({ info: { activity: "working" } });
  const acc = await u.res.request("pm1", HANDOFF);
  u.state.info = { ...u.state.info, activity: "idle" } as SessionInfo;
  u.turnEnd();
  await until(() => u.startups.length === 1);
  const run = u.startups[0]!;
  const note = migrationNoteText({ path: "/p/pm1" });
  assert.ok(run.prompt.startsWith("[bantou] リセッションで再起動した"));
  assert.ok(run.prompt.includes(HANDOFF));
  assert.ok(run.prompt.endsWith(note), "引継ぎの後ろに、区切って付く");
  assert.ok(run.prompt.indexOf("--- ここまで ---") < run.prompt.indexOf(note));
  assert.deepEqual(run.handoff, { id: acc.handoff_id, stored: "file", migration: true });
  for (const repositoryMigration of [null, { state: "blocked", reason: "x" }] as const) {
    const p = unit({ info: { activity: "working", repositoryMigration } as never });
    const a = await p.res.request("pm1", HANDOFF);
    p.state.info = { ...p.state.info, activity: "idle" } as SessionInfo;
    p.turnEnd();
    await until(() => p.startups.length === 1);
    assert.equal(p.startups[0]!.prompt.includes("移行の指示"), false);
    assert.deepEqual(p.startups[0]!.handoff, { id: a.handoff_id, stored: "file" });
  }
});

test("起床の起動の指示: 参照に migration の印が在る時だけ後始末の指示が付く（prepared でも、印の無い参照には付けない = 起点を替えない起動）", async () => {
  const u = unit({ info: { activity: "working" } });
  const acc = await u.res.request("pm1", HANDOFF); // file に保存される
  const plain = await u.res.prepareWake("pm1", { id: acc.handoff_id, stored: "file" });
  assert.ok(plain.prompt.includes(HANDOFF));
  assert.equal(plain.prompt.includes("移行の指示"), false);
  assert.deepEqual(plain.handoff, { id: acc.handoff_id, stored: "file" });
  const mig = await u.res.prepareWake("pm1", { id: acc.handoff_id, stored: "file", migration: true });
  assert.ok(mig.prompt.startsWith("[bantou] スリープから起こした"));
  assert.ok(mig.prompt.includes(HANDOFF) && mig.prompt.endsWith(migrationNoteText({ path: "/p/pm1" })));
  assert.deepEqual(mig.handoff, { id: acc.handoff_id, stored: "file", migration: true });
});

test("requestMigration: session_resession が付かない種類（jai）は依頼せず、center が作った代替の引継ぎで起動し直す（指示に代替の旨と後始末の指示）", async () => {
  const u = unit({ info: { agent: "jai" } });
  assert.deepEqual(await u.res.requestMigration("pm1"), { asked: true });
  assert.deepEqual(u.inputs, [], "依頼の文は入れない");
  assert.equal(u.startups.length, 1);
  const run = u.startups[0]!;
  assert.ok(run.prompt.includes(FALLBACK_WAKE_NOTE));
  assert.ok(run.prompt.includes("center が作った代替の引継ぎ"));
  assert.ok(run.prompt.endsWith(migrationNoteText({ path: "/p/pm1" })));
  assert.equal(run.handoff?.fallback, true);
  assert.equal(run.handoff?.migration, true);
  assert.equal(u.res.pending("pm1"), false);
  // 裏の作業の数が分からない時は、止めて起動し直さない
  const unknown = unit({ info: { agent: "jai", backgroundKnown: false } });
  assert.match((await unknown.res.requestMigration("pm1")).reason ?? "", /裏の作業が在るか分からない/);
  assert.equal(unknown.startups.length, 0);
});

// ---- center の起動での用意（本物の SessionManager） ----

test("center の起動（D11）: repository の無い記録に置き場を用意してから、旧い配置（起点 = path）で起こす。repository の在る記録・config 由来は触らない", async () => {
  const dir = newDir();
  const oldPath = join(dir, "old", "m1");
  mkdirSync(oldPath, { recursive: true });
  writeFileSync(join(oldPath, "work.txt"), "w");
  const newPath = join(dir, "new", "m2");
  mkdirSync(newPath, { recursive: true });
  await real.initLocal(newPath);
  const cfgPath = join(dir, "cfg", "c1");
  mkdirSync(cfgPath, { recursive: true });
  let inits = 0;
  const r = rig({ dir, records: [legacy("m1", oldPath, { zzFuture: { keep: [1, 2] } }), legacy("m2", newPath, { repository: REPO })], repoLayout: { ...real, initLocal: async (p) => void (inits++, await real.initLocal(p)) } });
  // config 由来の project（session の記録には無い。supervisor にだけ在る）
  r.tui.sup.add({ name: "c1", path: cfgPath, permissionMode: "auto" } as ProjectConfig);
  await r.mgr.restore();
  await ready(r, "m1");
  await ready(r, "m2");
  assert.equal(inits, 1, "用意するのは対象の 1 件だけ");
  assert.equal(await real.exists(oldPath), true);
  assert.deepEqual(r.info("m1").repositoryMigration, { state: "prepared" });
  assert.equal(r.info("m1").repository, null);
  assert.deepEqual(r.info("m2").repository, REPO);
  assert.equal(r.info("m2").repositoryMigration, null);
  assert.equal(r.info("c1").source, "config");
  assert.equal(r.info("c1").repositoryMigration, null);
  assert.equal(existsSync(join(cfgPath, "repo")), false);
  // 起点: 旧い session は path のまま、新しい session は <path>/repo
  assert.deepEqual(r.cwds().sort(), [oldPath, join(newPath, "repo")].sort());
  assert.deepEqual(r.tui.cwdSet, [], "この時点では起点を替えない");
  assert.equal(readFileSync(join(oldPath, "work.txt"), "utf8"), "w");
  // 記録: 状態は次の保存で一緒に書かれ（復帰だけでは file を書き換えない）、知らない項目は残る（前の版が未知の項目を保持するのと同じ作り）。新しい session の記録には付かない
  await r.mgr.updateSettings("m1", { instructions: "x" });
  await until(() => r.saved("m1")?.repositoryMigration !== undefined);
  assert.deepEqual(r.saved("m1")?.repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.saved("m1")?.zzFuture, { keep: [1, 2] });
  assert.equal("repository" in r.saved("m1")!, false);
  assert.equal("repositoryMigration" in r.saved("m2")!, false);
  assert.ok(r.logs.some((l) => l.includes("移行の用意") && l.includes("m1")));
});

test("center の起動: 版 1 でない repo が在る session（D1）と、git が使えない時は blocked と理由を持ち、旧い配置のまま起きる。起動は止まらない", async () => {
  const dir = newDir();
  const conflict = join(dir, "old", "b1");
  mkdirSync(join(conflict, "repo"), { recursive: true });
  writeFileSync(join(conflict, "repo", "mine.txt"), "mine");
  const ok = join(dir, "old", "b2");
  const r = rig({ dir, records: [legacy("b1", conflict), legacy("b2", ok)] });
  await r.mgr.restore();
  await ready(r, "b1");
  await ready(r, "b2");
  assert.equal(r.info("b1").repositoryMigration?.state, "blocked");
  assert.ok(r.info("b1").repositoryMigration?.reason?.includes(join(conflict, "repo")));
  assert.equal(readFileSync(join(conflict, "repo", "mine.txt"), "utf8"), "mine");
  assert.deepEqual(r.info("b2").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.cwds().sort(), [conflict, ok].sort());
  assert.ok(r.logs.some((l) => l.includes("移行を見送る") && l.includes("b1")));
  // blocked の session は、引継ぎつきの起動し直しでも起点を替えない（断って元の会話のまま）
  await assert.rejects(r.mgr.restartFresh("b1", migratingRun()), /移行の用意が無い/);
  assert.equal(r.info("b1").state, "connected");
  assert.deepEqual(r.tui.cwdSet, []);
  await r.close();
  // 邪魔な物を退けると、次の center の起動で用意し直す
  rmSync(join(conflict, "repo"), { recursive: true });
  const r2 = rig({ dir });
  await r2.mgr.restore();
  assert.deepEqual(r2.info("b1").repositoryMigration, { state: "prepared" });
  await r2.close();

  // git が返って来ない: 上限で blocked にして、起動は進む
  const dir4 = newDir();
  const p4 = join(dir4, "old", "h1");
  const r4 = rig({ dir: dir4, records: [legacy("h1", p4)], prepareTimeoutMs: 30, repoLayout: { ...real, exists: () => new Promise<boolean>(() => {}) } });
  await r4.mgr.restore();
  await ready(r4, "h1");
  assert.equal(r4.info("h1").repositoryMigration?.state, "blocked");
  assert.match(r4.info("h1").repositoryMigration?.reason ?? "", /終わらない/);
  assert.deepEqual(r4.cwds(), [p4]);

  // git が使えない
  const dir3 = newDir();
  const p3 = join(dir3, "old", "g1");
  const r3 = rig({ dir: dir3, records: [legacy("g1", p3)], repoLayout: { ...real, exists: async () => false, initLocal: async () => { throw new RepoError("git_unavailable", "git を起こせない: git"); } } });
  await r3.mgr.restore();
  await ready(r3, "g1");
  assert.equal(r3.info("g1").repositoryMigration?.state, "blocked");
  assert.match(r3.info("g1").repositoryMigration?.reason ?? "", /git を起こせない/);
  assert.deepEqual(r3.cwds(), [p3]);
});

// ---- 動いている session: 依頼 → リセッション → 起点の切り替え ----

test("動いている session: 手が空くと center が移行を依頼し、リセッションで起点が <path>/repo に替わる。最初の発言は引継ぎと後始末の指示。center は path の中身を動かさない", async () => {
  const dir = newDir();
  const path = join(dir, "old", "m1");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "work.txt"), "w");
  // 端末の頃の記録（会話の印が無い）: 復帰で会話の道へ引き継がれ（E1）、その上で移行する
  const r = rig({ dir, records: [{ ...legacy("m1", path), conversation: undefined, conversationId: "s-old" }] });
  await r.mgr.restore();
  await ready(r, "m1");
  assert.deepEqual(r.cwds(), [path]);
  assert.equal(r.started()[0]!.argv[r.started()[0]!.argv.indexOf("--resume") + 1], "s-old", "復帰は旧い起点・元の会話");
  assert.equal(r.users().some((u) => u.startsWith(MIGRATION_ASK_MARK)), false, "起きただけでは依頼しない（turn の終わり・待機中の event で入れる）");
  // turn が 1 つ終わる → 依頼が center の発言で入る
  assert.equal(await r.mgr.conversationSend?.("m1", "こんにちは"), true);
  await until(() => r.users().some((u) => u.startsWith(MIGRATION_ASK_MARK)), 10000, "ask");
  assert.equal(r.users().find((u) => u.startsWith(MIGRATION_ASK_MARK)), migrationAskText(path));
  const um = r.events("m1").filter((e) => e.kind === "user_message").at(-1) as { from?: unknown };
  assert.deepEqual(um.from, { kind: "center" });
  // 依頼の turn の中で agent が引継ぎを渡す → turn の終わりで起動し直す
  await until(() => r.info("m1").activity === "working");
  const acc = await r.resession.request("m1", HANDOFF);
  await until(() => r.users().some((u) => u.startsWith("[bantou] リセッションで再起動した")), 10000, "first");
  const first = r.users().find((u) => u.startsWith("[bantou] リセッションで再起動した"))!;
  assert.ok(first.includes(HANDOFF) && first.includes(`id=${acc.handoff_id}`));
  assert.ok(first.endsWith(migrationNoteText({ path })));
  assert.equal(r.cwds().at(-1), join(path, "repo"));
  assert.deepEqual(r.tui.cwdSet, [["m1", join(path, "repo")]]);
  assert.deepEqual(r.info("m1").repository, REPO);
  assert.equal(r.info("m1").repositoryMigration, null);
  assert.equal(r.info("m1").path, path, "path はプロジェクトのパスのまま");
  // 渡し終えると、控えた引継ぎの参照と waking は消える
  await until(() => r.saved("m1")?.sleepHandoff === undefined && r.saved("m1")?.waking === undefined && r.saved("m1")?.repository !== undefined, 10000, "delivered");
  assert.deepEqual(r.saved("m1")?.repository, REPO);
  assert.equal("repositoryMigration" in r.saved("m1")!, false);
  assert.equal(readFileSync(join(path, "work.txt"), "utf8"), "w");
  assert.equal(existsSync(join(path, "repo", "main", "work.txt")), false, "移すのは cap（center は移さない）");
  // 移った後は依頼しない
  await ready(r, "m1");
  assert.equal(await r.mgr.conversationSend?.("m1", "続き"), true);
  await until(() => r.users().at(-1) === "続き");
  await ready(r, "m1");
  await sleep(50);
  assert.equal(r.users().filter((u) => u.startsWith(MIGRATION_ASK_MARK)).length, 1);
  assert.equal(r.logs.some((l) => l.includes("zq-migrate-body")), false);
});

test("断られる間（worker の返事待ち）は旧い配置のまま動き、依頼もリセッションも通らない。理由が無くなると移る", async () => {
  const dir = newDir();
  const path = join(dir, "old", "w1");
  const r = rig({ dir, records: [legacy("w1", path)] });
  r.remote.waitingReply = 1;
  await r.mgr.restore();
  await ready(r, "w1");
  assert.equal(await r.mgr.conversationSend?.("w1", "こんにちは"), true);
  await until(() => r.logs.some((l) => l.includes("移行の依頼を見送り") && l.includes("worker_reply")), 10000, "refused");
  assert.equal(r.users().some((u) => u.startsWith(MIGRATION_ASK_MARK)), false);
  // 利用者の指示などで agent が呼んでも、今の安全確認が断る
  await assert.rejects(resessionInTurn(r, "w1"), /worker_reply/);
  await ready(r, "w1");
  assert.deepEqual([...new Set(r.cwds())], [path]);
  assert.deepEqual(r.info("w1").repositoryMigration, { state: "prepared" });
  assert.equal(r.info("w1").repository, null);
  assert.deepEqual(r.tui.cwdSet, []);
  // 返事が済んだ後の turn の終わりで依頼が入り、リセッションで移る
  r.remote.waitingReply = 0;
  assert.equal(await r.mgr.conversationSend?.("w1", "返事が来た"), true);
  await until(() => r.users().some((u) => u.startsWith(MIGRATION_ASK_MARK)), 10000, "ask");
  await until(() => r.info("w1").activity === "working");
  await r.resession.request("w1", HANDOFF);
  await until(() => r.cwds().at(-1) === join(path, "repo"), 10000, "switched");
  assert.deepEqual(r.info("w1").repository, REPO);
  // 旧環境（今までの起点）が、この session の参照フォルダに足されている（新しい起点の cap が後始末で親フォルダを読み書きできる）
  assert.deepEqual((r.saved("w1")?.settings as { addDirs?: string[] } | undefined)?.addDirs, [path]);
});

test("新しい起点で起動できなかった時: 記録と起点を旧い配置に戻し、元の会話で起こし直す。次のリセッションで移る", async () => {
  const dir = newDir();
  const path = join(dir, "old", "f1");
  const r = rig({ dir, records: [legacy("f1", path)] });
  await r.mgr.restore();
  await ready(r, "f1");
  const acc = await resessionInTurn(r, "f1");
  writeFileSync(r.failFile, "once"); // 次の起動（新しい起点）だけ落ちる
  await until(() => r.logs.some((l) => l.includes("移行を戻した")), 10000, "reverted");
  await ready(r, "f1");
  assert.equal(existsSync(r.failFile), false, "新しい起点での起動が落ちた");
  assert.deepEqual(r.tui.cwdSet, [["f1", join(path, "repo")], ["f1", undefined]]);
  assert.deepEqual([...new Set(r.cwds())], [path], "起きたのは旧い起点だけ");
  assert.ok(r.started().at(-1)!.argv.includes("--resume"), "元の会話で起こし直す");
  assert.equal(r.info("f1").repository, null);
  assert.deepEqual(r.info("f1").repositoryMigration, { state: "prepared" });
  await until(() => r.saved("f1")?.repositoryMigration?.state === "prepared" && !("repository" in r.saved("f1")!));
  assert.equal(r.saved("f1")?.sleepHandoff, undefined);
  assert.equal(r.saved("f1")?.waking, undefined);
  // 引継ぎは置き場に残っている
  assert.equal((JSON.parse(readFileSync(join(dir, "handoffs", "f1.json"), "utf8")) as { id: string }).id, acc.handoff_id);
  // 次のリセッションで移る
  await resessionInTurn(r, "f1");
  await until(() => r.cwds().at(-1) === join(path, "repo"), 10000, "switched");
  assert.deepEqual(r.info("f1").repository, REPO);
  assert.equal(r.info("f1").repositoryMigration, null);
});

test("引継ぎの無い起動し直し（指示なしの restartFresh）では、起点を替えない", async () => {
  const dir = newDir();
  const path = join(dir, "old", "n1");
  const r = rig({ dir, records: [legacy("n1", path)] });
  await r.mgr.restore();
  await ready(r, "n1");
  await r.mgr.restartFresh("n1");
  await ready(r, "n1");
  assert.deepEqual(r.cwds(), [path, path]);
  assert.deepEqual(r.info("n1").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.tui.cwdSet, []);
});

test("切り替える時に置き場が消えていたら作り直し、壊れていたら替えずに blocked にする（止めずに断る。元の会話は動いたまま）", async () => {
  const dir = newDir();
  const gone = join(dir, "old", "e1");
  const broken = join(dir, "old", "e2");
  const r = rig({ dir, records: [legacy("e1", gone), legacy("e2", broken)] });
  await r.mgr.restore();
  await ready(r, "e1");
  await ready(r, "e2");
  rmSync(join(gone, "repo"), { recursive: true });
  await r.mgr.restartFresh("e1", migratingRun());
  assert.equal(await real.exists(gone), true);
  assert.deepEqual(r.info("e1").repository, REPO);
  assert.equal(r.cwds().at(-1), join(gone, "repo"));
  rmSync(join(broken, "repo", ".git"));
  const launchesBefore = r.cwds().length;
  await assert.rejects(r.mgr.restartFresh("e2", migratingRun()), /新しい配置へ移せない/);
  assert.equal(r.info("e2").repositoryMigration?.state, "blocked");
  assert.equal(r.info("e2").repository, null);
  assert.equal(r.info("e2").state, "connected", "止めていない");
  assert.equal(r.cwds().length, launchesBefore);
});

// ---- 眠っている・止まっている session（D12） ----

test("眠っている session（引継ぎつき）: 起こすと新しい起点で新しい会話として起き、引継ぎと後始末の指示が最初の発言で渡る", async () => {
  const dir = newDir();
  const path = join(dir, "old", "s1");
  putHandoff(dir, "s1", "h-sleep-1");
  const r = rig({ dir, records: [legacy("s1", path, { sleeping: true, sleepHandoff: { id: "h-sleep-1", stored: "file" }, conversationId: "s-old" })] });
  await r.mgr.restore();
  assert.equal(r.info("s1").sleeping, true);
  assert.deepEqual(r.info("s1").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.cwds(), [], "眠ったまま（起こさない・起点も替えない）");
  assert.deepEqual(r.tui.cwdSet, []);
  await r.mgr.wake("s1");
  await until(() => r.users().length > 0, 10000, "first");
  assert.deepEqual(r.wakeRefs, [{ id: "h-sleep-1", stored: "file", migration: true }]);
  const first = r.users()[0]!;
  assert.ok(first.startsWith("[bantou] スリープから起こした"));
  assert.ok(first.includes(HANDOFF) && first.endsWith(migrationNoteText({ path })));
  assert.deepEqual(r.cwds(), [join(path, "repo")]);
  assert.equal(r.started()[0]!.argv.includes("--resume"), false, "新しい会話");
  assert.deepEqual(r.info("s1").repository, REPO);
  assert.equal(r.info("s1").repositoryMigration, null);
  await until(() => r.saved("s1")?.sleepHandoff === undefined && r.saved("s1")?.waking === undefined && r.saved("s1")?.repository !== undefined, 10000, "delivered");
  assert.equal("repositoryMigration" in r.saved("s1")!, false);
});

test("眠っている session（引継ぎ無し）: 会話を失わせないよう旧い配置のまま元の会話で起こす（移るのは起きた後のリセッション）", async () => {
  const dir = newDir();
  const path = join(dir, "old", "s2");
  const r = rig({ dir, records: [legacy("s2", path, { sleeping: true, conversationId: "s-old" })] });
  await r.mgr.restore();
  await r.mgr.wake("s2");
  await ready(r, "s2");
  assert.deepEqual(r.cwds(), [path]);
  const argv = r.started()[0]!.argv;
  assert.equal(argv[argv.indexOf("--resume") + 1], "s-old", "元の会話");
  assert.deepEqual(r.info("s2").repositoryMigration, { state: "prepared" });
  assert.equal(r.info("s2").repository, null);
  assert.deepEqual(r.wakeRefs, [], "代替の引継ぎは作らない");
  // 起きた後は、動いている session の道で移る
  await resessionInTurn(r, "s2");
  await until(() => r.cwds().at(-1) === join(path, "repo"), 10000, "switched");
  assert.deepEqual(r.info("s2").repository, REPO);
});

test("眠っている session: 新しい起点で起こせなければ、旧い配置に戻して眠ったまま（引継ぎは残る）。直した後の起床で移る", async () => {
  const dir = newDir();
  const path = join(dir, "old", "s3");
  putHandoff(dir, "s3", "h-sleep-3");
  const r = rig({ dir, records: [legacy("s3", path, { sleeping: true, sleepHandoff: { id: "h-sleep-3", stored: "file" } })] });
  await r.mgr.restore();
  writeFileSync(r.failFile, "1");
  await assert.rejects(r.mgr.wake("s3"), /起動失敗/);
  assert.equal(r.info("s3").sleeping, true);
  assert.equal(r.info("s3").repository, null);
  assert.deepEqual(r.info("s3").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.tui.cwdSet, [["s3", join(path, "repo")], ["s3", undefined]]);
  await until(() => r.saved("s3")?.sleeping === true && r.saved("s3")?.repositoryMigration?.state === "prepared");
  assert.deepEqual(r.saved("s3")?.sleepHandoff, { id: "h-sleep-3", stored: "file" });
  assert.equal("repository" in r.saved("s3")!, false);
  assert.equal(r.saved("s3")?.waking, undefined);
  rmSync(r.failFile);
  await r.mgr.wake("s3");
  await until(() => r.users().length > 0, 10000, "first");
  assert.ok(r.users()[0]!.includes(HANDOFF) && r.users()[0]!.endsWith(migrationNoteText({ path })));
  assert.deepEqual(r.cwds(), [join(path, "repo")]);
  assert.deepEqual(r.info("s3").repository, REPO);
});

test("止まっている session（利用者が止めた）: 引継ぎが残っていれば起こす時に移り、無ければ旧い配置のまま元の会話で起きる", async () => {
  const dir = newDir();
  const withHandoff = join(dir, "old", "t1");
  const plain = join(dir, "old", "t2");
  putHandoff(dir, "t1", "h-stop-1");
  const r = rig({ dir, records: [legacy("t1", withHandoff, { userStopped: true, sleepHandoff: { id: "h-stop-1", stored: "file" } }), legacy("t2", plain, { userStopped: true, conversationId: "s-old" })] });
  await r.mgr.restore();
  await sleep(50);
  assert.deepEqual(r.cwds(), [], "止めた session は center の起動で起こさない");
  assert.deepEqual(r.info("t1").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.info("t2").repositoryMigration, { state: "prepared" });
  await r.mgr.restartSession("t1");
  await until(() => r.users().length > 0, 10000, "first");
  assert.ok(r.users()[0]!.startsWith("[bantou] スリープから起こした") && r.users()[0]!.includes(HANDOFF) && r.users()[0]!.endsWith(migrationNoteText({ path: withHandoff })));
  assert.deepEqual(r.cwds(), [join(withHandoff, "repo")]);
  assert.deepEqual(r.info("t1").repository, REPO);
  await r.mgr.restartSession("t2");
  await ready(r, "t2");
  assert.equal(r.cwds().at(-1), plain);
  assert.deepEqual(r.info("t2").repositoryMigration, { state: "prepared" });
  assert.equal(r.info("t2").repository, null);
});

test("眠っている session（引継ぎも会話の id も無い）: center が作った代替の引継ぎで、新しい起点に起きる（今も代替で起こす場面。続ける会話が無い）", async () => {
  const dir = newDir();
  const path = join(dir, "old", "s4");
  const r = rig({ dir, fallback: true, records: [legacy("s4", path, { sleeping: true })] });
  await r.mgr.restore();
  await r.mgr.wake("s4");
  await until(() => r.users().length > 0, 10000, "first");
  const first = r.users()[0]!;
  assert.ok(first.startsWith("[bantou] スリープから起こした") && first.includes(FALLBACK_WAKE_NOTE) && first.endsWith(migrationNoteText({ path })));
  assert.deepEqual(r.cwds(), [join(path, "repo")]);
  assert.deepEqual(r.info("s4").repository, REPO);
  assert.equal((r.wakeRefs[0] as { fallback?: boolean; migration?: boolean }).fallback, true);
  assert.equal((r.wakeRefs[0] as { fallback?: boolean; migration?: boolean }).migration, true);
});

// ---- center の起動し直しをまたぐ（冪等） ----

test("冪等: 用意済みの session は次の center の起動で作り直さない。移った session は二度移さない", async () => {
  const dir = newDir();
  const path = join(dir, "old", "i1");
  let inits = 0;
  const layout: RepoLayout = { ...real, initLocal: async (p) => void (inits++, await real.initLocal(p)) };
  const r1 = rig({ dir, records: [legacy("i1", path)], repoLayout: layout });
  await r1.mgr.restore();
  await ready(r1, "i1");
  assert.equal(inits, 1);
  await r1.close();
  // 用意だけ済んだ所で center が起動し直した
  const r2 = rig({ dir, repoLayout: layout });
  await r2.mgr.restore();
  await r2.mgr.start("i1", { resume: true }); // close が止めた印を付けたので、明示して起こす
  await ready(r2, "i1");
  assert.equal(inits, 1);
  assert.equal(commits(path), 1);
  assert.deepEqual(r2.info("i1").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r2.cwds().slice(-1), [path]);
  // 移す
  await r2.mgr.restartFresh("i1", migratingRun());
  await until(() => r2.saved("i1")?.repository !== undefined && r2.saved("i1")?.sleepHandoff === undefined, 10000, "switched");
  writeFileSync(join(path, "repo", "main", "moved.txt"), "m");
  await r2.close();
  // 移った後に center が起動し直した
  const r3 = rig({ dir, repoLayout: layout });
  await r3.mgr.restore();
  await r3.mgr.start("i1", { resume: true });
  await ready(r3, "i1");
  assert.equal(inits, 1);
  assert.deepEqual(r3.info("i1").repository, REPO);
  assert.equal(r3.info("i1").repositoryMigration, null);
  assert.equal(r3.cwds().at(-1), join(path, "repo"));
  assert.equal(readFileSync(join(path, "repo", "main", "moved.txt"), "utf8"), "m");
  // 移行済みの session の引継ぎつきの起動し直しは、ただのリセッション（指示に移行の印が無い）
  await r3.mgr.restartFresh("i1", { prompt: "引継ぎ Y", settle: () => {}, handoff: { id: "h2", stored: "file" } });
  assert.deepEqual(r3.tui.cwdSet, []);
  assert.equal(r3.cwds().at(-1), join(path, "repo"));
});

test("冪等: 置き場を作った後・記録を保存する前に center が終わっていても、次の起動で在る置き場をそのまま使う", async () => {
  const dir = newDir();
  const path = join(dir, "old", "i2");
  mkdirSync(path, { recursive: true });
  await real.initLocal(path);
  let inits = 0;
  const r = rig({ dir, records: [legacy("i2", path)], repoLayout: { ...real, initLocal: async (p) => void (inits++, await real.initLocal(p)) } });
  await r.mgr.restore();
  assert.equal(inits, 0);
  assert.deepEqual(r.info("i2").repositoryMigration, { state: "prepared" });
  assert.equal(commits(path), 1);
});

test("冪等: 起点を替えた後・引継ぎが渡る前に center が終わった記録は、次の起動で同じ引継ぎと後始末の指示を新しい起点で渡し直す", async () => {
  const dir = newDir();
  const path = join(dir, "old", "i3");
  mkdirSync(path, { recursive: true });
  await real.initLocal(path);
  putHandoff(dir, "i3", "h-cut-1");
  // 切り替えの保存の形（repository・引継ぎの参照（migration）・waking）
  const r = rig({ dir, records: [legacy("i3", path, { repository: REPO, sleepHandoff: { id: "h-cut-1", stored: "file", migration: true }, waking: true })] });
  await r.mgr.restore();
  await until(() => r.users().length > 0, 10000, "first");
  const first = r.users()[0]!;
  assert.ok(first.includes(HANDOFF) && first.endsWith(migrationNoteText({ path })));
  assert.deepEqual(r.cwds(), [join(path, "repo")]);
  assert.equal(r.started()[0]!.argv.includes("--resume"), false);
  await until(() => r.saved("i3")?.sleepHandoff === undefined && r.saved("i3")?.waking === undefined, 10000, "delivered");
  assert.deepEqual(r.saved("i3")?.repository, REPO);
  assert.deepEqual(r.tui.cwdSet, [], "もう替わっている（替え直さない）");
});

test("用意済みの session のフォルダを移動（update の move）しても、置き場は新しい場所で版 1 の形のまま", async () => {
  const dir = newDir();
  const path = join(dir, "old", "v1");
  const moved = join(dir, "moved", "v1");
  const r = rig({ dir, records: [legacy("v1", path)] });
  await r.mgr.restore();
  await ready(r, "v1");
  await r.mgr.update({ name: "v1", path: moved, move: true });
  assert.equal(await real.exists(moved), true);
  assert.deepEqual(r.info("v1").repositoryMigration, { state: "prepared" });
  assert.equal(r.cwds().at(-1), moved);
});

// ---- codex の会話の session ----

test("codex の session: 記録（agent-sessions.json）に置き場を用意して旧い起点で起き、引継ぎつきの起動し直しで <path>/repo に替わる", async () => {
  const dir = newDir();
  const path = join(dir, "old", "cx1");
  const r = rig({ dir, codex: true, agentRecords: [legacy("cx1", path, { agent: "codex" })] });
  await r.mgr.restore();
  const sup = () => r.mgr.conversationOf?.("cx1")?.supervisor;
  await until(() => sup()?.state === "ready", 10000, "codex ready");
  assert.equal(r.info("cx1").agent, "codex");
  assert.deepEqual(r.info("cx1").repositoryMigration, { state: "prepared" });
  assert.deepEqual(r.codexStarted(), [path]);
  await r.mgr.restartFresh("cx1", migratingRun("引継ぎ CX"));
  await until(() => r.codexStarted().length === 2 && sup()?.state === "ready", 10000, "codex restarted");
  assert.deepEqual(r.codexStarted(), [path, join(path, "repo")]);
  assert.deepEqual(r.info("cx1").repository, REPO);
  assert.equal(r.info("cx1").repositoryMigration, null);
  await until(() => r.events("cx1").some((e) => e.kind === "user_message" && (e as { text?: string }).text === "引継ぎ CX"), 10000, "first message");
  await until(() => r.saved("cx1")?.repository !== undefined && r.saved("cx1")?.sleepHandoff === undefined, 10000, "delivered");
  assert.equal(r.saved("cx1")?.agent, "codex");
});

// ---- 画面の口 ----

test("GraphQL: Session.repositoryMigration に state と reason が出る。途中でない session は null", async () => {
  const info = (name: string, extra: Record<string, unknown> = {}) => ({
    name, path: `/w/${name}`, state: "stopped", sleeping: false, pid: null, sessionUrl: null, startedAt: null, source: "session", contextUsage: null,
    activity: "unknown", activityAt: null, background: { subagents: 0, tasks: 0 }, backgroundKnown: true, remote: { running: 0, waitingReply: 0 }, inputLocked: false,
    instructions: false, auth: "ok", loginUrl: null, loginError: null, agent: "claude", agentId: "claude", agentName: "claude", model: null, capabilities: null,
    ...extra,
  });
  const by: Record<string, Record<string, unknown>> = { a: { repositoryMigration: { state: "prepared" } }, b: { repositoryMigration: { state: "blocked", reason: "repo が既に在る" } }, c: { repositoryMigration: null }, d: {} };
  const services = { sessions: { create: async (i: { name: string }) => info(i.name, by[i.name]) }, log: () => {} };
  const q = (name: string) => `${name}: createSession(name:"${name}"){ name repositoryMigration { state reason } }`;
  const r = await graphql({ schema: buildSchema(), source: `mutation{ ${q("a")} ${q("b")} ${q("c")} ${q("d")} }`, contextValue: { services } });
  assert.equal(r.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(r.data)), {
    a: { name: "a", repositoryMigration: { state: "prepared", reason: null } },
    b: { name: "b", repositoryMigration: { state: "blocked", reason: "repo が既に在る" } },
    c: { name: "c", repositoryMigration: null },
    d: { name: "d", repositoryMigration: null },
  });
});

test("requestMigration: 一時チャットを開いている・開く途中の session には入れない（起動し直しで一時チャットが閉じるため）。閉じた後は入る", async () => {
  let open = true;
  const u = unit({ tempOpen: () => open });
  const r = await u.res.requestMigration("pm1");
  assert.equal(r.asked, false);
  assert.match(r.reason ?? "", /一時チャット/);
  assert.equal(u.inputs.length, 0);
  open = false;
  assert.deepEqual(await u.res.requestMigration("pm1"), { asked: true });
  assert.equal(u.inputs.length, 2);
});

test("設定で止める（migrateSessions: false）: 起動で置き場を用意せず、前の起動が残した途中の状態も外す。旧い配置のまま起きる", async () => {
  const dir = newDir();
  const path = join(dir, "old", "s1");
  mkdirSync(path, { recursive: true });
  const r = rig({ dir, noMigrate: true, records: [{ ...legacy("s1", path), repositoryMigration: { state: "prepared" } }] });
  await r.mgr.restore();
  await ready(r, "s1");
  assert.equal(existsSync(join(path, "repo")), false);
  assert.equal(r.info("s1").repositoryMigration, null);
  assert.equal(r.info("s1").repository, null);
  assert.deepEqual([...new Set(r.cwds())], [path]);
});
