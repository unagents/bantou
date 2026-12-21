/**
 * B12: 会話の session の起動の指示（restore・wake・restartFresh・app 再起動の確認・承認の知らせの足し）は、
 * 引数でなく initialize の後の user の 1 行（最初の発言。from は center）で渡す。最初の turn が始まるまで client の発言を lock する。
 * 偽の claude（test/fixtures/fake-claude-supervisor.mjs）だけを起こす。一時の dir は test の dir の中に作り、最後に消す。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { createApprovalNotifier } from "../src/approval-notify.js";
import { createApprovals } from "../src/approvals.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import type { ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createInputLock } from "../src/input-lock.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createRestartChecker, RESTART_CHECK_TEXT } from "../src/restart-check.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createStartupInput, type StartupOutcome, type StartupRun } from "../src/startup-input.js";
import { MAX_ARG_BYTES_LINUX } from "../src/startup-prompt.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-b12-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};
/** 引数の上限（Linux の 1 引数）を越える長い引継ぎ（3 byte の文字）。 */
const LONG = "[引継ぎ]\n" + "い".repeat(Math.ceil(MAX_ARG_BYTES_LINUX / 3) + 100) + "\n[末尾]";

/** TUI の supervisor の偽物（会話の session では start を呼ばれない事を calls で見る）。 */
function fakeTui() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const sup = {
    add: (p: ProjectConfig) => {
      calls.push(`add:${p.name}`);
      map.set(p.name, mk(p));
    },
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      calls.push(`start:${n}`);
      const s = map.get(n)!;
      s.state = "connected";
      return { ...s };
    },
    stop: async (n: string) => {
      calls.push(`stop:${n}`);
      const s = map.get(n);
      if (s) s.state = "stopped";
      return { ...s };
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

let n = 0;
function rig(extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) {
  const dir = join(ROOT, `r${++n}`);
  const userOut = join(dir, "user.jsonl");
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const tui = fakeTui();
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  // daemon.ts と同じ組み立て（InputLock の解けた知らせを StartupInput へ）
  const inputLock = createInputLock({ log, onUnlocked: (name, reason) => startup.onUnlocked(name, reason) });
  const startup = createStartupInput({ lock: inputLock, log });
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({
    config,
    supervisor: tui.sup,
    store,
    centerStore,
    log,
    waitMs: 0,
    startup,
    inputLocked: inputLock.isLocked,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_USER_OUT: userOut } },
    ...extra,
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  });
  const users = (): string[] =>
    existsSync(userOut)
      ? readFileSync(userOut, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { message: { content: unknown } })
          .map((u) => (typeof u.message.content === "string" ? u.message.content : JSON.stringify(u.message.content)))
      : [];
  const userEvents = (name: string) => (mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? []).filter((e) => e.kind === "user_message");
  return { mgr, tui, users, userEvents, inputLock, startup, store, logs, dir };
}

const runOf = (prompt: string) => {
  const outcomes: StartupOutcome[] = [];
  const run: StartupRun = { prompt, settle: (o) => void outcomes.push(o) };
  return { run, outcomes };
};

test("B12 restartFresh: 引数の上限を越える長い起動の指示も切らずに最初の発言（user の 1 行・from center）で届き、released で入力の停止が解ける。TUI の start は呼ばない", async () => {
  const r = rig();
  await r.mgr.create({ name: "cv1" });
  const { run, outcomes } = runOf(LONG);
  await r.mgr.restartFresh("cv1", run);
  await until(() => r.users().length >= 1);
  assert.equal(r.users().length, 1);
  assert.equal(r.users()[0], LONG, "切られずに全部届く");
  assert.ok(Buffer.byteLength(r.users()[0]!, "utf8") > MAX_ARG_BYTES_LINUX);
  const ev = r.userEvents("cv1");
  assert.equal(ev.length, 1);
  assert.deepEqual((ev[0] as { from?: unknown }).from, { kind: "center" });
  assert.deepEqual(outcomes, ["released"]);
  assert.equal(r.inputLock.isLocked("cv1"), false);
  assert.equal(r.startup.pending("cv1"), false);
  assert.equal(r.mgr.conversationInputLocked?.("cv1"), false);
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
  assert.equal(r.logs.some((l) => l.includes("いいい")), false, "本文を log に出さない");
  await r.mgr.delete("cv1");
});

test("B12 wake: 引継ぎつきの起床の指示が会話の session の最初の発言で届く（released）", async () => {
  const wakeOutcomes: StartupOutcome[] = [];
  const r = rig({ wakeStartup: async () => ({ prompt: `起床 ${LONG}`, settle: (o: StartupOutcome) => void wakeOutcomes.push(o) }) });
  await r.mgr.create({ name: "cw1" });
  await r.mgr.sleep("cw1", { handoff: { id: "h1", stored: "file" } });
  const before = r.users().length;
  await r.mgr.wake("cw1");
  await until(() => r.users().length > before);
  assert.equal(r.users().at(-1), `起床 ${LONG}`);
  assert.equal(r.users().length, before + 1);
  await until(() => wakeOutcomes.length >= 1);
  assert.deepEqual(wakeOutcomes, ["released"]);
  assert.equal(r.inputLock.isLocked("cw1"), false);
  // 引継ぎつきの起床は新しい会話（resume 無し）でも、眠りからの起こしなので区切りは wake（B13）
  assert.ok(r.mgr.conversationOf?.("cw1")?.hub.page("cw1", { latest: true }, 200).events.some((e) => e.kind === "divider"));
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
  await r.mgr.delete("cw1");
});

test("B12 restore: app 再起動の確認の文（承認の知らせの足し込み）が会話の session の最初の発言で 1 回だけ届き、ready での承認の知らせ直しと二重にならない", async () => {
  const dir = join(ROOT, `ap${++n}`);
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const req = await approvals.request("cr1", { question: "merge してよいか", options: ["する", "しない"], operation: "merge", target: { repo: "unagents/bantou", branch: "feat/x", commit: "abc" } } as never);
  await approvals.resolve(req.id, "する", { kind: "desktop", id: "t" } as never);
  const agentHub = createAgentEventHub();
  let mgrRef: ReturnType<typeof rig>["mgr"] | undefined;
  let startupRef: ReturnType<typeof rig>["startup"] | undefined;
  const ptyWrites: string[] = [];
  const notifier = createApprovalNotifier({
    approvals,
    notify: async () => ({ ok: true }),
    exists: () => true,
    core: { input: (_s, d) => (ptyWrites.push(d.toString()), true) },
    conversationOf: (s) => mgrRef?.conversationOf?.(s)?.supervisor,
    log: () => {},
    submitDelayMs: 1,
  });
  cleanups.push(async () => notifier.close());
  const checker = createRestartChecker({ resessionPending: () => false, log: () => {}, suffix: (s) => notifier.suffixFor(s) });
  // daemon.ts と同じ: owned = 起動の指示が渡っている途中（startupInput.pending）
  agentHub.subscribe((name, evs) => notifier.onEvents(name, evs, startupRef!.pending(name)));
  const r = rig({ restoreStartup: (name: string) => checker.prepare(name), onConversationAgentEvents: (name: string, evs) => agentHub.publish(name, evs) });
  mgrRef = r.mgr;
  startupRef = r.startup;
  await r.store.save([{ name: "cr1", path: join(r.dir, "ws", "cr1"), permissionMode: "auto", createdAt: "t", conversation: true }]);
  await r.mgr.restore();
  await until(() => r.users().length >= 1);
  await sleep(300);
  const u = r.users();
  assert.equal(u.length, 1, "最初の発言の 1 回だけ（ready の知らせ直しを別に送らない）");
  assert.ok(u[0]!.startsWith(RESTART_CHECK_TEXT));
  assert.match(u[0]!, new RegExp(`id=${req.id}`));
  assert.deepEqual(ptyWrites, []);
  assert.equal(r.inputLock.isLocked("cr1"), false);
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
  await r.mgr.delete("cr1");
});

test("B12 restore（起動の指示なし）: 会話の session に最初の発言を送らず、承認の知らせ直しは ready で 1 回（B18 の道）", async () => {
  const dir = join(ROOT, `ap${++n}`);
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const req = await approvals.request("cn1", { question: "merge してよいか", options: ["する", "しない"], operation: "merge", target: { repo: "unagents/bantou", branch: "feat/x", commit: "abc" } } as never);
  await approvals.resolve(req.id, "する", { kind: "desktop", id: "t" } as never);
  const agentHub = createAgentEventHub();
  let mgrRef: ReturnType<typeof rig>["mgr"] | undefined;
  let startupRef: ReturnType<typeof rig>["startup"] | undefined;
  const notifier = createApprovalNotifier({ approvals, notify: async () => ({ ok: true }), exists: () => true, core: { input: () => true }, conversationOf: (s) => mgrRef?.conversationOf?.(s)?.supervisor, log: () => {}, submitDelayMs: 1 });
  cleanups.push(async () => notifier.close());
  agentHub.subscribe((name, evs) => notifier.onEvents(name, evs, startupRef!.pending(name)));
  const r = rig({ restoreStartup: () => undefined, onConversationAgentEvents: (name: string, evs) => agentHub.publish(name, evs) });
  mgrRef = r.mgr;
  startupRef = r.startup;
  await r.store.save([{ name: "cn1", path: join(r.dir, "ws", "cn1"), permissionMode: "auto", createdAt: "t", conversation: true }]);
  await r.mgr.restore();
  await until(() => r.users().length >= 1);
  await sleep(300);
  assert.equal(r.users().length, 1);
  assert.match(r.users()[0]!, new RegExp(`id=${req.id}`));
  assert.equal(r.users()[0]!.startsWith(RESTART_CHECK_TEXT), false);
  await r.mgr.delete("cn1");
});

test("B12 lock: 最初の発言を送るまで（関門の待ちの間も）inputLocked、送ったら解ける。sessions の conversationInputLocked から引ける", async () => {
  let open!: () => void;
  const gate = new Promise<void>((res) => (open = res));
  // 関門（preflight）を持つ supervisor を直に作る（sessions の関門は trust の記録が要るので、supervisor の単位で見る）
  const dir = join(ROOT, `l${++n}`);
  const budget = createBufferBudget({ epoch: "e" });
  const hub = createConversationHub({ budget });
  const sent: boolean[] = [];
  const s: ConversationSupervisor = createClaudeTestConversation({
    session: "cl1",
    guard: createProcessGuard({ lockPath: (x) => lockFileIn(join(dir, x)) }),
    hub,
    budget,
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env },
    preflight: async () => (await gate, { ok: true }),
    firstMessage: { text: "最初の指示" },
    onFirstMessage: (ok) => void sent.push(ok),
  });
  cleanups.push(() => s.stop());
  assert.equal(s.inputLocked, true);
  const started = s.start();
  await sleep(50);
  assert.equal(s.state, "starting");
  assert.equal(s.inputLocked, true, "関門の待ちの間は locked");
  open();
  assert.deepEqual(await started, { ok: true });
  assert.equal(s.inputLocked, false, "最初の turn が始まったら解ける");
  assert.equal(s.state, "busy");
  assert.deepEqual(sent, [true]);
  // client の発言は解けた後なら届く
  await until(() => s.state === "ready");
  assert.equal(await s.send("次", { kind: "desktop", id: "d" } as never), true);
  await s.stop();
});

test("B12 lock: 最初の発言が無ければ ready で解ける。止めたら onFirstMessage は false で 1 回", async () => {
  const dir = join(ROOT, `l${++n}`);
  const budget = createBufferBudget({ epoch: "e" });
  const hub = createConversationHub({ budget });
  const mk = (session: string, o: Partial<Parameters<typeof createClaudeTestConversation>[0]> = {}) => {
    const s = createClaudeTestConversation({ session, guard: createProcessGuard({ lockPath: (x) => lockFileIn(join(dir, x)) }), hub, budget, claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env }, ...o });
    cleanups.push(() => s.stop());
    return s;
  };
  const plain = mk("p1");
  assert.equal(plain.inputLocked, true);
  assert.deepEqual(await plain.start(), { ok: true });
  assert.equal(plain.state, "ready");
  assert.equal(plain.inputLocked, false);
  await plain.stop();

  const sent: boolean[] = [];
  const gated = mk("p2", { preflight: () => new Promise(() => {}), firstMessage: { text: "x" }, onFirstMessage: (ok) => void sent.push(ok) });
  void gated.start();
  await sleep(30);
  assert.equal(gated.inputLocked, true);
  await gated.stop();
  assert.equal(gated.inputLocked, false);
  assert.deepEqual(sent, [false]);
});

test("B12 sessions: conversationInputLocked は起動の指示の無い会話の session なら作り終えた時（ready）に false。知らない session も false", async () => {
  const r = rig();
  // create は awaited（関門なし）なので、作り終えた時は ready（起動の指示なし）= 解けている
  await r.mgr.create({ name: "cs1" });
  assert.equal(r.mgr.conversationInputLocked?.("cs1"), false);
  assert.equal(r.mgr.isConversationSession?.("cs1"), true);
  assert.equal(r.mgr.conversationInputLocked?.("nope"), false);
  await r.mgr.delete("cs1");
});

test("B12 sessions: 起動の指示を渡す途中で止めたら failed（引継ぎは残る扱い）で解ける", async () => {
  // 起動の失敗: claude の実行 file を存在しない物にした会話の supervisor は spawn で落ちる
  const bad = rig({ conversation: { claudePath: join(ROOT, "no-such-claude"), prefixArgs: [] } } as never);
  await bad.mgr.create({ name: "cf2" });
  const { run, outcomes } = runOf("指示");
  await bad.mgr.restartFresh("cf2", run).catch(() => {});
  await until(() => outcomes.length >= 1);
  assert.deepEqual(outcomes, ["failed"]);
  assert.equal(bad.inputLock.isLocked("cf2"), false);
  assert.equal(bad.startup.pending("cf2"), false);
  await bad.mgr.delete("cf2").catch(() => {});
});
