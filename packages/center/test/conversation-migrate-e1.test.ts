/**
 * E1: 印の無い claude・codex の端末の session を、次に起こす時（restore・wake）に会話の道へ引き継ぐ。
 * 偽の claude（fake-claude-supervisor.mjs）・偽の codex app-server（fake-codex-conversation.mjs）だけで動かす。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e1-"));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
const oldPath = process.env.PATH;
before(() => {
  mkdirSync(join(ROOT, "bin"), { recursive: true });
  writeFileSync(join(ROOT, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  process.env.PATH = `${join(ROOT, "bin")}:${oldPath}`;
});
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  process.env.PATH = oldPath;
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

function fakeTui(live: Set<string>, launchFail?: string) {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const st = (n: string): RcStatus => ({ ...map.get(n)!, state: live.has(n) ? "connected" : "stopped" }) as RcStatus;
  const base = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => (calls.push(`start:${n}`), st(n)),
    stop: async (n: string) => (calls.push(`stop:${n}`), st(n)),
    status: st,
    list: () => [...map.keys()].map(st),
  } as Record<string | symbol, unknown>;
  if (launchFail !== undefined) base.conversationLaunch = async () => ({ ok: false, error: launchFail });
  const sup = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

let n = 0;
async function rig(records: Partial<SavedSession>[], opt: { view?: boolean; live?: string[]; launchFail?: string } = {}) {
  const dir = join(ROOT, `r${++n}`);
  mkdirSync(dir, { recursive: true });
  const full = records.map((r) => ({ path: join(dir, "ws", r.name!), permissionMode: "auto", createdAt: "2026-12-01T00:00:00Z", ...r })) as SavedSession[];
  const cl = full.filter((r) => r.agent !== "codex");
  const cx = full.filter((r) => r.agent === "codex");
  writeFileSync(join(dir, "sessions.json"), JSON.stringify(cl));
  writeFileSync(join(dir, "agent-sessions.json"), JSON.stringify(cx));
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: opt.view ?? true }, join(dir, "c.json"));
  const tui = fakeTui(new Set(opt.live ?? []), opt.launchFail);
  const logs: string[] = [];
  const mgr = createSessionManager({
    config,
    supervisor: tui.sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    centerStore: createJsonObjectStore(join(dir, "center-settings.json"), () => {}),
    log: (m: string) => void logs.push(m),
    waitMs: 0,
    namedAgentInfo: (id: string) => (id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null),
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  });
  const sup = (name: string) => mgr.conversationOf?.(name)?.supervisor;
  const texts = (name: string) => (mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? []).map((e) => (e as { text?: string }).text ?? "");
  const saved = (name: string): SavedSession | undefined =>
    ["sessions.json", "agent-sessions.json"].flatMap((f) => (existsSync(join(dir, f)) ? (JSON.parse(readFileSync(join(dir, f), "utf8")) as SavedSession[]) : [])).find((s) => s.name === name);
  return { mgr, tui, logs, sup, texts, saved };
}

test("E1 restore: 印の無い claude は印が付き、保存した会話の id で --resume（会話の道）。端末は起こさない", async () => {
  const r = await rig([{ name: "c1", conversationId: "cl-old" }]);
  await r.mgr.restore();
  await until(() => r.sup("c1")?.state === "ready");
  assert.equal(r.sup("c1")?.sessionId, "cl-old");
  assert.equal(r.saved("c1")?.conversation, true);
  assert.equal(r.mgr.isConversationSession?.("c1"), true);
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
});

test("E1 restore: 印の無い codex は thread/resume に rollout の id が渡る", async () => {
  const r = await rig([{ name: "x1", agent: "codex", conversationId: "rollout-9" }]);
  await r.mgr.restore();
  await until(() => r.sup("x1")?.state === "ready" && r.texts("x1").includes("resumed rollout-9"));
  assert.equal(r.saved("x1")?.conversation, true);
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
});

test("E1 wake: 眠っている印の無い claude・codex も会話の道で resume する", async () => {
  const r = await rig([
    { name: "c2", conversationId: "cl-sleep", sleeping: true },
    { name: "x2", agent: "codex", conversationId: "rollout-s", sleeping: true },
  ]);
  await r.mgr.restore();
  await r.mgr.wake("c2");
  await r.mgr.wake("x2");
  await until(() => r.sup("c2")?.state === "ready" && r.sup("x2")?.state === "ready");
  assert.equal(r.sup("c2")?.sessionId, "cl-sleep");
  await until(() => r.texts("x2").includes("resumed rollout-s"));
  assert.equal(r.saved("c2")?.conversation, true);
  assert.equal(r.saved("x2")?.conversation, true);
  assert.deepEqual(r.tui.calls.filter((c) => c.startsWith("start:")), []);
});

test("E1 id が無い時は新しい会話で起こし、log に 1 行", async () => {
  const r = await rig([{ name: "c3" }, { name: "x3", agent: "codex" }]);
  await r.mgr.restore();
  await until(() => r.sup("c3")?.state === "ready" && r.sup("x3")?.state === "ready");
  assert.equal(r.sup("c3")?.sessionId, "s1");
  assert.equal(r.texts("x3").some((t) => t.startsWith("resumed")), false);
  assert.ok(r.logs.some((l) => l.includes("引き継ぐ会話の id が無い") && l.includes("c3")));
  assert.equal(r.saved("c3")?.conversation, true);
});

test("E2-2 conversationView=false でも印の無い session は会話の道へ移る（設定は読み捨て）", async () => {
  const r = await rig([{ name: "c4", conversationId: "cl-old" }], { view: false });
  await r.mgr.restore();
  await until(() => r.sup("c4")?.state === "ready");
  assert.equal(r.tui.calls.includes("start:c4"), false);
  assert.equal(r.saved("c4")?.conversation, true);
});

test("E1 動いている端末の session は止めず・印も付けない", async () => {
  const r = await rig([{ name: "c5", conversationId: "cl-old" }], { live: ["c5"] });
  await r.mgr.restore();
  assert.equal(r.tui.calls.some((c) => c.startsWith("stop:")), false);
  assert.equal(r.saved("c5")?.conversation, undefined);
  assert.equal(r.sup("c5"), undefined);
});

test("E2-2 M1: spec が組めない移る session は印を付けず端末の道へも渡さず、error の状態と理由を返し、会話の id も残す", async () => {
  const r = await rig([{ name: "m1", conversationId: "cl-keep" }], { launchFail: "boom" });
  await r.mgr.restore();
  assert.equal(r.tui.calls.includes("start:m1"), false);
  assert.equal(r.saved("m1")?.conversation, undefined);
  assert.equal(r.saved("m1")?.conversationId, "cl-keep");
  assert.ok(r.logs.some((l) => l.includes("会話の起動を組めない") && l.includes("m1")));
});

test("R39 H2: 印の在る session の spec 失敗では会話の id を消さず、error の理由が出る", async () => {
  const r = await rig([{ name: "m2", conversationId: "cl-keep", conversation: true }], { launchFail: "boom" });
  await r.mgr.restore();
  assert.equal(r.saved("m2")?.conversationId, "cl-keep");
  assert.ok(r.logs.some((l) => l.includes("会話の起動を組めない") && l.includes("m2")));
});

test("R39 L1・L2: 名前つきの claude 系（agentId つき）も移り、restore の終わりにまとめの log が出る", async () => {
  const r = await rig([{ name: "n1", agentId: "claude", conversationId: "cl-n" }, { name: "n2" }]);
  await r.mgr.restore();
  await until(() => r.sup("n1")?.state === "ready");
  assert.equal(r.saved("n1")?.conversation, true);
  assert.ok(r.logs.some((l) => l.includes("会話の道へ移した 2 件（新しい会話 0 件・error 0 件）")));
});

test("E2-2 conversationView=false でも create は常に印を付けて会話の道で起こす（claude・codex）", async () => {
  const r = await rig([], { view: false });
  await r.mgr.create({ name: "n1" });
  await r.mgr.create({ name: "n2", agent: "codex" });
  assert.equal(r.saved("n1")?.conversation, true);
  assert.equal(r.saved("n2")?.conversation, true);
  assert.equal(r.mgr.isConversationSession?.("n1"), true);
  assert.equal(r.mgr.isConversationSession?.("n2"), true);
});
