/**
 * B13: 会話の session のリセッション・スリープ・起こし。
 * スリープの依頼は pty への貼り付けでなく supervisor の発言（from は center）で入れ、turn の終わり（turn_end）で眠る / 起動し直す。
 * 引継ぎは新しい process の最初の発言（B12 の firstMessage）で渡り、区切りは hub の divider（resession / wake）が 1 つ。起こしの起動が失敗したら眠りに戻す。
 * daemon.ts と同じ組み立て（resession・sessions・AgentEvent の配り）を偽の claude（test/fixtures/fake-claude-supervisor.mjs）だけで行う。
 * 一時の dir は test の dir の中に作り、最後に消す。本物の claude は起こさない。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createInputLock } from "../src/input-lock.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createResessioner, SLEEP_ASK_TEXT } from "../src/resession.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createStartupInput } from "../src/startup-input.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-b13-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};
const HANDOFF = "仕掛かり: B13 の test。次の一手: 起こしてから続き。秘密の語 zq-handoff-body";

/** TUI の supervisor の偽物（会話の session では start を呼ばれない事を calls で見る）。 */
function fakeTui() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const sup = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      calls.push(`start:${n}`);
      return { ...map.get(n)! };
    },
    stop: async (n: string) => ({ ...map.get(n) }),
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
function rig(o: { standIn?: boolean; slowMs?: number } = {}) {
  const dir = join(ROOT, `r${++n}`);
  const userOut = join(dir, "user.jsonl");
  const failFile = join(dir, "fail");
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const tui = fakeTui();
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const inputLock = createInputLock({ log, onUnlocked: (name, reason) => startup.onUnlocked(name, reason) });
  const startup = createStartupInput({ lock: inputLock, log });
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore(join(dir, "center-settings.json"), () => {});
  const agentEvents = createAgentEventHub();
  const activity = createSessionActivityTracker();
  const pty = { push: 0, input: 0 };
  const noticed: string[] = [];
  let mgr: SessionManager;
  const resession = createResessioner({
    info: (name) => {
      const x = mgr.list().find((y) => y.name === name);
      // 身代わり（知らせの道）の部品として見せる（会話の session でも依頼を知らせの道へ流さない事を見る）
      return x && o.standIn ? ({ ...x, capabilities: { ...(x as { capabilities?: object }).capabilities, messenger: "stand-in" } } as typeof x) : x;
    },
    notify: o.standIn ? (_n: string, t: string) => (noticed.push(t), true) : undefined,
    restartFresh: (name, st) => mgr.restartFresh(name, st),
    sleepNow: (name, ref) => mgr.sleep(name, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (name, id) => mgr.clearSleepHandoff(name, id),
    saveToMemory: async () => "none",
    readFromMemory: async () => "none",
    core: {
      push: () => {
        pty.push++;
        return true;
      },
      input: () => {
        pty.input++;
        return true;
      },
    },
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
    store,
    centerStore,
    log,
    waitMs: 0,
    startup,
    inputLocked: inputLock.isLocked,
    activity: (name, startedAt, running) => activity.get(name, startedAt, running),
    wakeStartup: (name, h) => resession.prepareWake(name, h),
    onConversationAgentEvents: (name, evs) => agentEvents.publish(name, evs),
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_USER_OUT: userOut, FAKE_FAIL_FILE: failFile, FAKE_SLOW_MARK: "スリープの依頼", FAKE_SLOW_MS: String(o.slowMs ?? 400) } },
  } as Parameters<typeof createSessionManager>[0]);
  // daemon.ts と同じ順: 作業状態 → リセッション
  agentEvents.subscribe((name, evs) => {
    const s = mgr.list().find((x) => x.name === name);
    if (s) activity.applyEvents(name, evs, s.startedAt);
  });
  agentEvents.subscribe((name, evs) => resession.onEvents(name, evs));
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
  const events = (name: string) => mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? [];
  const dividers = (name: string) => events(name).filter((e) => e.kind === "divider").map((e) => (e as { reason?: string }).reason);
  const info = (name: string) => mgr.list().find((x) => x.name === name)!;
  return { noticed, mgr, resession, tui, users, events, dividers, info, pty, logs, failFile, startup };
}

/** 動いていて待機中（idle）になるまで待つ。 */
const ready = async (r: ReturnType<typeof rig>, name: string) => {
  await until(() => r.info(name)?.state === "connected" && r.mgr.conversationInputLocked?.(name) === false && r.info(name).activity === "idle");
};

/** スリープの依頼 → 依頼の turn の中で session_resession（agent の道具の呼びの代わり）→ turn_end で眠る。 */
const sleepWithHandoff = async (r: ReturnType<typeof rig>, name: string) => {
  const before = r.users().length;
  const res = await r.resession.requestSleep(name);
  assert.equal(res.pending, true);
  // 依頼は center の発言で入る（pty に書かない）
  await until(() => r.users().length > before);
  assert.equal(r.users().at(-1), SLEEP_ASK_TEXT);
  const um = r.events(name).filter((e) => e.kind === "user_message").at(-1) as { from?: unknown; text?: string };
  assert.deepEqual(um.from, { kind: "center" });
  // 依頼の turn が始まった（turn-started）後、turn の最中に道具で引継ぎを渡す
  await until(() => r.info(name).activity === "working");
  const acc = await r.resession.request(name, HANDOFF);
  assert.equal(acc.accepted, true);
  // turn_end で眠る
  await until(() => r.info(name).sleeping === true);
  return acc;
};

test("B13 スリープ → 起こし: 依頼は center の発言、turn_end で眠り、起こすと新しい process の最初の発言で引継ぎが渡り、divider(wake) が 1 つ。pty への書き込み 0", async () => {
  const r = rig();
  await r.mgr.create({ name: "cs1" });
  await ready(r, "cs1");
  const acc = await sleepWithHandoff(r, "cs1");
  assert.deepEqual(r.dividers("cs1"), [], "眠らせる時は区切りを入れない");
  const before = r.users().length;
  await r.mgr.wake("cs1");
  await until(() => r.users().length > before);
  const first = r.users().at(-1)!;
  assert.ok(first.startsWith("[bantou] スリープから起こした"));
  assert.ok(first.includes(HANDOFF), "引継ぎの本文が切られずに最初の発言で渡る");
  assert.ok(first.includes(`id=${acc.handoff_id}`));
  assert.deepEqual(r.dividers("cs1"), ["wake"]);
  // 渡し終えた（released）ので記録から参照が外れる
  await until(() => r.startup.pending("cs1") === false);
  assert.equal(r.info("cs1").sleeping, false);
  assert.deepEqual(r.pty, { push: 0, input: 0 });
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
  assert.equal(r.logs.some((l) => l.includes("zq-handoff-body")), false, "引継ぎの本文を log に出さない");
  await r.mgr.delete("cs1");
});

test("B13 リセッション: turn の中の申告 → turn_end → 新しい process に引継ぎが最初の発言で渡り、divider(resession) が 1 つ。pty への書き込み 0", async () => {
  const r = rig();
  await r.mgr.create({ name: "cr1" });
  await ready(r, "cr1");
  const pidBefore = r.mgr.conversationOf?.("cr1")?.supervisor?.pid;
  // turn の最中（遅い発言）に agent が session_resession を呼ぶ
  const sent = r.users().length;
  assert.equal(await r.mgr.conversationSend?.("cr1", "スリープの依頼ではない遅い作業"), true);
  await until(() => r.info("cr1").activity === "working");
  await until(() => r.users().length > sent); // 子がこの発言を書き終えてから、次の発言を数え始める
  const acc = await r.resession.request("cr1", HANDOFF);
  // 遅い作業の発言が後から届く事があるので、件数でなく「リセッションの引継ぎの発言」が届くまで待つ
  await until(() => r.users().some((u) => u.startsWith("[bantou] リセッションで再起動した")));
  const first = r.users().find((u) => u.startsWith("[bantou] リセッションで再起動した"))!;
  assert.ok(first.startsWith("[bantou] リセッションで再起動した"));
  assert.ok(first.includes(HANDOFF));
  assert.ok(first.includes(`id=${acc.handoff_id}`));
  assert.notEqual(r.mgr.conversationOf?.("cr1")?.supervisor?.pid, pidBefore, "新しい process");
  assert.deepEqual(r.dividers("cr1"), ["resession"]);
  const um = r.events("cr1").filter((e) => e.kind === "user_message").at(-1) as { from?: unknown };
  assert.deepEqual(um.from, { kind: "center" });
  await until(() => r.resession.pending("cr1") === false);
  assert.deepEqual(r.pty, { push: 0, input: 0 });
  assert.equal(r.logs.some((l) => l.includes("zq-handoff-body")), false);
  await r.mgr.delete("cr1");
});

test("B13 起こしの起動が失敗したら眠りに戻す（引継ぎの参照は残り、次の起こしで渡る）", async () => {
  const r = rig();
  await r.mgr.create({ name: "cf1" });
  await ready(r, "cf1");
  await sleepWithHandoff(r, "cf1");
  writeFileSync(r.failFile, "1");
  await assert.rejects(r.mgr.wake("cf1"), /起動失敗/);
  assert.equal(r.info("cf1").sleeping, true, "眠りに戻る");
  assert.equal(r.info("cf1").state, "stopped");
  // 直してから起こすと、残った引継ぎが渡る
  rmSync(r.failFile);
  const before = r.users().length;
  await r.mgr.wake("cf1");
  await until(() => r.users().length > before);
  assert.ok(r.users().at(-1)!.includes(HANDOFF));
  assert.equal(r.info("cf1").sleeping, false);
  assert.ok(r.dividers("cf1").every((d) => d === "wake"));
  assert.deepEqual(r.pty, { push: 0, input: 0 });
  await r.mgr.delete("cf1");
});

test("起こしの起動が 1 回目だけ落ちた時も、起動の失敗として眠りに戻す（起こせた事にしない。引継ぎは残り、次の起こしで渡る）", async () => {
  const r = rig();
  await r.mgr.create({ name: "co1" });
  await ready(r, "co1");
  await sleepWithHandoff(r, "co1");
  writeFileSync(r.failFile, "once");
  await assert.rejects(r.mgr.wake("co1"), /起動失敗/);
  assert.equal(existsSync(r.failFile), false, "1 回目の起動が落ちた");
  assert.equal(r.info("co1").sleeping, true, "眠りに戻る");
  const before = r.users().length;
  await r.mgr.wake("co1");
  await until(() => r.users().length > before);
  assert.ok(r.users().at(-1)!.includes(HANDOFF));
  assert.equal(r.info("co1").sleeping, false);
  await r.mgr.delete("co1");
});

for (const how of ["停止", "モデルの変更（中断して起こし直す）"] as const) {
  test(`スリープの依頼の turn の途中の${how}: center が止めた為の中断を「依頼が流れた」と見ず、代わりに眠らせない`, async () => {
    // 偽の子が自分で result を出す前に center が止める（負荷で依頼から停止までが延びても、偽の子の success が先に出ない長さ）。止めれば即終わるので test の時間は増えない
    const r = rig(how === "停止" ? { slowMs: 5000 } : {});
    const name = how === "停止" ? "cz1" : "cz2";
    await r.mgr.create({ name });
    await ready(r, name);
    await r.resession.requestSleep(name);
    await until(() => r.info(name).activity === "working");
    if (how === "停止") await r.mgr.stop(name);
    else assert.equal((await r.mgr.setModel(name, "opus", { restart: true, interrupt: true })).modelRestarted, true);
    assert.equal(r.events(name).filter((e) => e.kind === "turn_end").at(-1)?.result, "interrupted");
    // 依頼が流れた時は、turn の終わりの知らせの中で（同期に）log へ出して眠らせに掛かる。止め終えた時に出ていなければ、掛かっていない
    assert.equal(r.logs.some((l) => l.includes("依頼が流れた")), false, r.logs.join("\n"));
    assert.equal(r.info(name).sleeping, false);
    assert.equal(r.info(name).state, how === "停止" ? "stopped" : "connected");
    assert.equal(r.resession.pending(name), true, "依頼の印は、切り替える前と同じく残る");
    await r.mgr.delete(name);
  });
}

test("B13 会話の session の依頼は supervisor の状態で断る（起動中・止まっている）。pty に書かない", async () => {
  const r = rig();
  await r.mgr.create({ name: "cb1" });
  await ready(r, "cb1");
  assert.equal(r.mgr.conversationBlock?.("cb1"), null);
  await r.mgr.stop("cb1");
  assert.equal(r.mgr.conversationBlock?.("cb1"), "session が実行中でない");
  assert.equal(await r.mgr.conversationSend?.("cb1", "x"), false);
  assert.deepEqual(r.pty, { push: 0, input: 0 });
  await r.mgr.delete("cb1");
});

test("W137 リセッション（会話の道）: 同じ名前の登録が center の一覧・保存・TUI の supervisor のどれにも 1 つだけで、新しい process に引継ぎが渡る。TUI の start は呼ばない", async () => {
  const r = rig();
  await r.mgr.create({ name: "cr9" });
  await ready(r, "cr9");
  const sent = r.users().length;
  assert.equal(await r.mgr.conversationSend?.("cr9", "スリープの依頼ではない遅い作業"), true);
  await until(() => r.info("cr9").activity === "working");
  await until(() => r.users().length > sent);
  const acc = await r.resession.request("cr9", HANDOFF);
  assert.equal(acc.accepted, true);
  // 遅い作業の発言は working になった後で fake の file へ届く事がある。件数でなく「引継ぎを含む発言が届く」まで待つ（件数の比べだと、遅れて届いた遅い作業の発言を引継ぎと取り違える）
  await until(() => r.users().some((u) => u.includes(HANDOFF)));
  await until(() => r.resession.pending("cr9") === false);
  assert.equal(r.mgr.list().filter((s) => s.name === "cr9").length, 1, "一覧に 1 つ");
  assert.equal(r.tui.sup.list().filter((s) => s.project === "cr9").length, 1, "supervisor の登録は 1 つ");
  assert.deepEqual(r.tui.calls, [], "TUI の start は呼ばない");
  await r.mgr.delete("cr9");
  assert.equal(r.tui.sup.list().filter((s) => s.project === "cr9").length, 0);
});

test("B13 身代わり（知らせの道）の部品でも、会話の session のスリープの依頼は知らせの道へ流さず supervisor の発言で届く", async () => {
  const r = rig({ standIn: true });
  await r.mgr.create({ name: "cs9" });
  await ready(r, "cs9");
  await sleepWithHandoff(r, "cs9");
  assert.deepEqual(r.noticed, [], "知らせの道（端末の道の単位）に依頼を積まない");
  assert.deepEqual(r.pty, { push: 0, input: 0 });
  await r.mgr.delete("cs9");
});
