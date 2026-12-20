/**
 * E2-2g3 会話の道（本物の supervisor + 偽の stream の claude）で、知らせの引き取り・受け渡し・restore の性質を確かめる。
 * 端末の道の元の test（claude-notice-race・claude-notice-wiring・notice-next-user-start・codex-notice-*）の assert の意味を、会話の道へ移す。
 * broker は test の側で模す（偽の claude は登録しないので、止める直前の未読 = broker の Map を、daemon と同じ createUnreadHandoff の link として渡す）。
 * 配線は daemon.ts と同じ（handoff → sessions、onConversationAgentEvents → wireReadyHandoff → gate.onReady、起動は restore → restoreStored）。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import { createNoticeStore } from "../src/notice-store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createUnreadHandoff, wireReadyHandoff } from "../src/unread-handoff.js";
import type { LinkClient, TakenMessage } from "../src/server-link.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e2g3-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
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
const held = (dir: string): number => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).reduce((n, f) => n + (JSON.parse(readFileSync(join(dir, f), "utf8")) as { records: unknown[] }).records.length, 0) : 0);
const mkMsg = (id: number, text: string): TakenMessage => ({ id, from_name: "peer", text, from_id: `p${id}`, sent_at: `2026-01-01T00:00:0${id}Z` });
const peerName = (x: string) => `${x}-cap`;

/** 同じ dir に何度でも center を組める（center の終了と起動し直し）。broker は dir ごとに 1 つ。 */
function world(tag: string, extra: Record<string, unknown> = {}) {
  const dir = join(ROOT, tag);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const broker = new Map<string, TakenMessage[]>();
  const failFile = join(dir, "fail");
  const argvOut = join(dir, "argv.json");
  const storeDir = join(dir, "pending-sleep-messages");
  const make = (opt: { restoring?: boolean; mgrExtra?: Record<string, unknown> } = {}) => {
    const agentEvents = createAgentEventHub();
    const got: { to: string; text: string }[] = [];
    let mgr!: SessionManager;
    const sup = createRemoteControlSupervisor({
      config, log,
      spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
      memoryOf: (name) => mgr.memoryOf(name),
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
    });
    const gate = createSleepGate({
      ...(opt.restoring ? { restoring: true } : {}),
      clientFactory: () => ({ connect: async () => {}, close: async () => {}, send: async () => ({}), onMessage: () => () => {}, peer: { id: "s" } }) as unknown as LinkClient,
      wake: async (name) => void (await mgr.wake(name)),
      deliver: async (to, text) => { got.push({ to, text }); return { ok: true }; },
      isSleeping: (name) => mgr.list().some((s) => s.name === name && s.sleeping),
      peerName,
      store: createNoticeStore(storeDir, log),
      sessionNames: () => mgr.list().map((s) => s.name),
      log,
      deliverIntervalMs: 5,
      deliverTimeoutMs: 200,
    });
    const handoff = createUnreadHandoff({
      link: {
        takeUnread: async (peer: string) => { const m = broker.get(peer) ?? []; broker.delete(peer); return m; },
        peerMarkOf: async () => null,
      } as never,
      gate: () => gate,
      peerName,
    });
    const events = createEventHub();
    // daemon の standIn.attach と同じ: session が消えたら gate.drop（預かりを消す）
    events.subscribe((ev) => { if (ev.reason === "deleted") void gate.drop(ev.name); });
    mgr = createSessionManager({
      config, supervisor: sup, events,
      store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
      agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), log),
      centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
      log, waitMs: 0,
      prepareTake: (name: string, to: string) => handoff.prepareTake(name, to),
      takeUnread: (name: string, to: string, ctx: unknown) => handoff.takeUnread(name, to, ctx),
      deliverKept: (to: string, taken: unknown[]) => handoff.deliverKept(to, taken),
      undoTaken: (to: string, taken: unknown[]) => handoff.undoTaken(to, taken),
      onConversationAgentEvents: (name: string, evs: never) => agentEvents.publish(name, evs),
      onSleepChange: (name: string, s: boolean) => gate.sync(name, s),
      conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: argvOut, FAKE_FAIL_FILE: failFile } },
      ...opt.mgrExtra,
      ...extra,
    } as Parameters<typeof createSessionManager>[0]);
    wireReadyHandoff({ events: agentEvents, infoOf: (name) => mgr.list().find((s) => s.name === name), gate: () => gate, log });
    const close = async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); await gate.close(); };
    cleanups.push(close);
    return { mgr, gate, handoff, got, close };
  };
  const toName = (r: { got: { to: string; text: string }[] }, text: string) => r.got.filter((g) => g.text.includes(text)).map((g) => g.to);
  return { dir, logs, broker, failFile, argvOut, storeDir, make, toName, argv: () => JSON.parse(readFileSync(argvOut, "utf8")) as { argv: string[] } };
}
const flag = (argv: string[], f: string): string[] => argv.flatMap((a, i) => (a === f ? [argv[i + 1]!] : []));

test("E2g3-a-rename 会話の道: 改名の止める直前の未読は、新しい名前へ 1 回だけ届き、file が空になる", async () => {
  const w = world("a1");
  const r = w.make();
  await r.mgr.create({ name: "n1" });
  await sleep(150);
  w.broker.set(peerName("n1"), [mkMsg(1, "m-rename")]);
  await r.mgr.update({ name: "n1", newName: "n2" });
  await until(() => w.toName(r, "m-rename").length >= 1);
  await sleep(150);
  assert.deepEqual(w.toName(r, "m-rename"), ["n2"]);
  assert.equal(held(w.storeDir), 0);
});

test("E2g3-a-resession 会話の道: リセッション（restartFresh）の止める直前の未読は、同じ名前へ 1 回だけ届き、file が空になる", async () => {
  const w = world("a2");
  const r = w.make();
  await r.mgr.create({ name: "f1" });
  await sleep(150);
  w.broker.set(peerName("f1"), [mkMsg(1, "m-fresh")]);
  await r.mgr.restartFresh("f1");
  await until(() => w.toName(r, "m-fresh").length >= 1);
  await sleep(150);
  assert.deepEqual(w.toName(r, "m-fresh"), ["f1"]);
  assert.equal(held(w.storeDir), 0);
});

test("E2g3-a-center 会話の道: center の終了で預かった未読は、次の起動（restore → restoreStored）で 1 回だけ届き、file が空になる", async () => {
  const w = world("a3");
  const r1 = w.make();
  await r1.mgr.create({ name: "c1" });
  await sleep(150);
  w.broker.set(peerName("c1"), [mkMsg(1, "m-close")]);
  await r1.handoff.keepOnClose(["c1"]);
  assert.equal(held(w.storeDir), 1, "終了で file に残る");
  await r1.close();
  assert.deepEqual(w.toName(r1, "m-close"), [], "終了した center は渡さない");
  const r2 = w.make({ restoring: true });
  await r2.mgr.restore();
  await r2.gate.restoreStored();
  await until(() => w.toName(r2, "m-close").length >= 1);
  await sleep(200);
  assert.deepEqual(w.toName(r2, "m-close"), ["c1"]);
  assert.equal(held(w.storeDir), 0);
});

test("E2g3-b 会話の道: 引き取りの途中（deliver:false で file に残した直後）で center が終わっても、次の起動で渡る", async () => {
  const w = world("b1");
  const r1 = w.make();
  await r1.mgr.create({ name: "b1" });
  await sleep(150);
  // 止める直前の引き取り（takeUnread）が済み、渡す（deliverKept）前に center が終わった形
  w.broker.set(peerName("b1"), [mkMsg(1, "m-mid")]);
  await r1.handoff.takeUnread("b1", "b1");
  assert.equal(held(w.storeDir), 1);
  assert.equal(w.broker.get(peerName("b1")), undefined, "broker からは引き取り済み");
  await r1.close();
  const r2 = w.make({ restoring: true });
  await r2.mgr.restore();
  await r2.gate.restoreStored();
  await until(() => w.toName(r2, "m-mid").length >= 1);
  await sleep(200);
  assert.deepEqual(w.toName(r2, "m-mid"), ["b1"]);
  assert.equal(held(w.storeDir), 0);
});

test("E2g3-c 会話の道: 引き取りの後に session を消しても、別の session へ渡らず、file も残らない", async () => {
  const w = world("c1");
  const r = w.make();
  await r.mgr.create({ name: "d1" });
  await r.mgr.create({ name: "d2" });
  await sleep(150);
  w.broker.set(peerName("d1"), [mkMsg(1, "m-del")]);
  await r.handoff.takeUnread("d1", "d1");
  assert.equal(held(w.storeDir), 1);
  await r.mgr.delete("d1");
  await sleep(300);
  assert.deepEqual(w.toName(r, "m-del").filter((t) => t !== "d1"), [], "別の session へ渡らない");
  assert.equal(held(w.storeDir), 0, "消した session の預かりは残らない");
  // 消した後に同じ名前の別の session を作っても、前の知らせは渡らない
  r.got.length = 0;
  await r.mgr.create({ name: "d1" });
  await sleep(300);
  assert.deepEqual(w.toName(r, "m-del"), []);
  // 次の起動で、一覧に無い session の預かり（消した後の残り）は渡さない（sleep-gate の sessionNames）
  createNoticeStore(w.storeDir, () => {}).save("ghost", [{ text: "for-ghost", status: "held" }]);
  await r.close();
  const r2 = w.make({ restoring: true });
  await r2.mgr.restore();
  await r2.gate.restoreStored();
  await sleep(300);
  assert.deepEqual(r2.got.filter((g) => g.text.includes("for-ghost")), [], "消えた session へは渡らない");
});

test("E2g3-i 会話の道: agent の入れ替えの起動が失敗したら、元の会話の id（--resume）で起こし直す", async () => {
  const w = world("i1", {
    namedAgentInfo: (id: string) => (id === "claude" || id === "alt" ? { kind: "claude", name: id, isDefault: id === "claude" } : null),
    log: (m: string) => {
      w.logs.push(m);
      // 入れ替えた agent の起動が失敗した後（元の agent で起こし直す前）に、失敗の指定を外す
      if (m.includes("入れ替えた agent で起動できない。元の agent で起こし直す")) rmSync(w.failFile, { force: true });
    },
  });
  const r = w.make();
  await r.mgr.create({ name: "i1" });
  await until(() => (JSON.parse(readFileSync(join(w.dir, "sessions.json"), "utf8")) as SavedSession[]).some((s) => s.name === "i1" && s.conversationId === "s1"));
  writeFileSync(w.failFile, "1");
  await assert.rejects(r.mgr.setAgent("i1", "alt", { refusal: () => null }), /元に戻した/);
  await until(() => !!r.mgr.conversationOf?.("i1") && flag(w.argv().argv, "--resume").length > 0);
  assert.deepEqual(flag(w.argv().argv, "--resume"), ["s1"], "元の会話の id を指して起こし直す");
});

test("E2g3-h 会話の道の restore: claude の記録を先に起こし、codex の起動が遅くても claude は待たない", async () => {
  const slow = join(ROOT, "slow-codex.mjs");
  const gate = join(ROOT, "codex-gate");
  rmSync(gate, { force: true });
  // 時間でなく門（file）で codex の起動を止める。門が開くまで codex は起動しない
  writeFileSync(slow, `import { existsSync } from "node:fs";\nwhile (!existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 20));\nawait import(${JSON.stringify(FAKE_CODEX)});\n`);
  const binDir = join(ROOT, "bin");
  mkdirSync(binDir, { recursive: true });
  const w = world("h1", { conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: join(ROOT, "h1", "argv.json") }, codexPath: process.execPath, codexPrefixArgs: [slow] }, namedAgentInfo: (id: string) => (id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null) });
  mkdirSync(join(w.dir, "ws", "hc"), { recursive: true });
  mkdirSync(join(w.dir, "ws", "hx"), { recursive: true });
  const now = "2026-01-01T00:00:00Z";
  await createJsonListStore<SavedSession>(join(w.dir, "sessions.json"), () => {}).save([{ name: "hc", path: join(w.dir, "ws", "hc"), permissionMode: "auto", conversation: true, createdAt: now }] as SavedSession[]);
  await createJsonListStore<SavedSession>(join(w.dir, "agent-sessions.json"), () => {}).save([{ name: "hx", path: join(w.dir, "ws", "hx"), permissionMode: "auto", conversation: true, agent: "codex", createdAt: now }] as SavedSession[]);
  const oldPath = process.env.PATH;
  writeFileSync(join(binDir, "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  process.env.PATH = `${binDir}:${oldPath}`;
  try {
    const r = w.make();
    const restoring = r.mgr.restore();
    // 門が閉じている間（codex は起動できない）に claude が準備完了になる = claude は codex を待たない
    await until(() => r.mgr.conversationOf?.("hc")?.supervisor?.state === "ready", 15000);
    assert.ok(!existsSync(gate), "claude の準備完了は codex の門が開く前");
    writeFileSync(gate, "1");
    await restoring;
    assert.ok(r.mgr.list().some((s) => s.name === "hx"), "codex の記録も復帰する");
  } finally {
    process.env.PATH = oldPath;
  }
});
