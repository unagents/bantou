/**
 * E1d: 引き継ぎの直し（R40）。E1: 印の無い claude・codex の端末の session を、次に起こす時（restore・wake）に会話の道へ引き継ぐ。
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

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e1d-"));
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
    reapOrphans: async (n: string) => void calls.push(`reap:${n}`),
    stop: async (n: string) => (calls.push(`stop:${n}`), st(n)),
    status: st,
    list: () => [...map.keys()].map(st),
  } as Record<string | symbol, unknown>;
  if (launchFail !== undefined) base.conversationLaunch = async () => ({ ok: false, error: launchFail });
  const sup = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

let n = 0;
async function rig(records: Partial<SavedSession>[], opt: { view?: boolean; live?: string[]; launchFail?: string; trust?: boolean; env?: Record<string, string> } = {}) {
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
    conversation: { ...(opt.trust ? { trustFile: join(dir, "trust.json") } : {}), ...(opt.env ? { env: opt.env } : {}), claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  });
  const sup = (name: string) => mgr.conversationOf?.(name)?.supervisor;
  const texts = (name: string) => (mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? []).map((e) => (e as { text?: string }).text ?? "");
  const saved = (name: string): SavedSession | undefined =>
    ["sessions.json", "agent-sessions.json"].flatMap((f) => (existsSync(join(dir, f)) ? (JSON.parse(readFileSync(join(dir, f), "utf8")) as SavedSession[]) : [])).find((s) => s.name === name);
  const trustList = (): string[] => (existsSync(join(dir, "trust.json")) ? (Object.values(JSON.parse(readFileSync(join(dir, "trust.json"), "utf8")).agents).flat() as string[]) : []);
  return { dir, trustList, mgr, tui, logs, sup, texts, saved };
}

const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, "-");
const dividers = (r: Awaited<ReturnType<typeof rig>>, name: string) =>
  (r.mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? []).filter((e) => (e as { kind?: string }).kind === "divider").length;

test("E1d HIGH-1: 移る session は起こす前に孤児を回収する（reap が start より前）", async () => {
  const r = await rig([{ name: "h1", conversationId: "cl-old" }]);
  await r.mgr.restore();
  await until(() => r.sup("h1")?.state === "ready");
  assert.ok(r.tui.calls.includes("reap:h1"));
});

test("E1d HIGH-2: 信頼の記録が在る経路で resume が失敗したら、新しい会話で 1 回起こし直す", async () => {
  const r = await rig([{ name: "f1", conversationId: "cl-bad" }], { trust: true, env: { FAKE_EXIT_ON_RESUME: "1" } });
  await r.mgr.restore();
  await until(() => r.sup("f1")?.state === "ready");
  assert.equal(r.sup("f1")?.sessionId, "s1");
  await until(() => r.saved("f1")?.conversationId === "s1");
  assert.ok(r.logs.some((l) => l.includes("会話の引き継ぎに失敗") && l.includes("f1")));
  assert.ok(r.logs.some((l) => l.includes("新しい会話 1 件・error 0 件")));
});

test("E1d HIGH-2: 信頼の記録が在る経路で resume が成功すれば id のまま", async () => {
  const r = await rig([{ name: "f2", conversationId: "cl-ok" }], { trust: true });
  await r.mgr.restore();
  await until(() => r.sup("f2")?.state === "ready");
  assert.equal(r.sup("f2")?.sessionId, "cl-ok");
  assert.equal(r.saved("f2")?.conversationId, "cl-ok");
  assert.ok(r.logs.some((l) => l.includes("新しい会話 0 件・error 0 件")));
  assert.equal(dividers(r, "f2"), 1); // LOW-2: 区切りは 1 回
  const dv = (r.mgr.conversationOf?.("f2")?.hub.page("f2", { latest: true }, 200).events ?? []).filter((e) => (e as { kind?: string }).kind === "divider") as { reason: string }[];
  assert.equal(dv[0]?.reason, "migrated", "E1f LOW-2: 移った session の区切りは migrated");
});

test("E1d MED-1: 未信頼の cwd の移行は問わずに起き、cwd が信頼の記録に足される", async () => {
  const r = await rig([{ name: "t1", conversationId: "cl-t" }], { trust: true, env: { CLAUDE_CONFIG_DIR: join(ROOT, "nocfg") } });
  await r.mgr.restore();
  await until(() => r.sup("t1")?.state === "ready");
  assert.ok(r.trustList().some((p) => p.endsWith("/t1")));
});

test("E1d MED-1: 新しい session は今まで通り問う（信頼の記録に足さず、問いの答え待ちで ready にならない）", async () => {
  const r = await rig([], { trust: true, env: { CLAUDE_CONFIG_DIR: join(ROOT, "nocfg") } });
  await r.mgr.create({ name: "new1" });
  await sleep(600);
  assert.notEqual(r.sup("new1")?.state, "ready");
  assert.deepEqual(r.trustList(), []);
});

test("E1d MED-1: HOME 既定（configDirIsHome）の持ち主の確認は ~/.claude/projects の jsonl を見る", async () => {
  const home = join(ROOT, "home");
  const cwd = join(ROOT, "cwdh");
  mkdirSync(join(home, ".claude", "projects", enc(cwd)), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "me" }, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
  writeFileSync(join(home, ".claude", "projects", enc(cwd), "sid1.jsonl"), '{"type":"session-owner","accountUuid":"other"}\n');
  const asked: string[] = [];
  const { runLaunchGate } = await import("../src/conversation/launch-gate.js");
  const store = { trusts: async () => false, add: async () => {} };
  const broker = { requestGate: async (a: { toolName: string }) => (asked.push(a.toolName), "deny" as const) };
  const mk = (extra: object) => runLaunchGate({ agent: "claude", configDir: home, cwd, resumeSessionId: "sid1", store, broker, ...extra } as Parameters<typeof runLaunchGate>[0]);
  assert.equal((await mk({ configDirIsHome: true })).ok, false);
  assert.deepEqual(asked, ["center:session_owner"]);
  asked.length = 0;
  assert.equal((await mk({ configDirIsHome: true, skipOwnerCheck: true })).ok, true);
  assert.deepEqual(asked, []);
});

test("E1d MED-2: id の無い claude は cwd の最新の jsonl の id で戻り、id が保存され、会話が取り込まれる", async () => {
  const cfg = join(ROOT, "cfgm");
  const r = await rig([{ name: "i1" }], { env: { CLAUDE_CONFIG_DIR: cfg } });
  const path = join(r.dir, "ws", "i1");
  mkdirSync(join(cfg, "projects", enc(path)), { recursive: true });
  const line = (t: string) => JSON.stringify({ type: "user", sessionId: "x", message: { role: "user", content: t } }) + "\n";
  writeFileSync(join(cfg, "projects", enc(path), "older.jsonl"), line("old"));
  await sleep(30);
  writeFileSync(join(cfg, "projects", enc(path), "newer.jsonl"), line("new"));
  await r.mgr.restore();
  await until(() => r.sup("i1")?.state === "ready").catch((e) => { console.log(r.logs.join("\n")); throw e; });
  assert.equal(r.sup("i1")?.sessionId, "newer");
  await until(() => r.saved("i1")?.conversationId === "newer");
  assert.equal(dividers(r, "i1"), 1);
});

test("E1g: id が在り cwd の dir に無い（cwd が替わった）session の jsonl は projects の下を id で探して取り込む", async () => {
  const cfg = join(ROOT, "cfgg");
  const r = await rig([{ name: "g1", conversationId: "moved1" }], { env: { CLAUDE_CONFIG_DIR: cfg } });
  mkdirSync(join(cfg, "projects", "-some-old-cwd"), { recursive: true });
  writeFileSync(join(cfg, "projects", "-some-old-cwd", "moved1.jsonl"), JSON.stringify({ type: "user", sessionId: "moved1", message: { role: "user", content: "OLD-CWD-TEXT" } }) + "\n");
  await r.mgr.restore();
  await until(() => r.sup("g1")?.state === "ready").catch((e) => { console.log(r.logs.join("\n")); throw e; });
  assert.ok(r.texts("g1").includes("OLD-CWD-TEXT"));
});

test("E1g: 移りながら resume する時、conversationLaunch は 1 回だけ（取り込みと起動で spec を使い回す）", async () => {
  const cfg = join(ROOT, "cfgh");
  const r = await rig([{ name: "g2", conversationId: "same1" }], { env: { CLAUDE_CONFIG_DIR: cfg } });
  const launched: string[] = [];
  (r.tui.sup as unknown as Record<string, unknown>).conversationLaunch = async (name: string) => {
    launched.push(name);
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: cfg };
    delete env.CLAUDECODE;
    return { ok: true, command: process.execPath, args: [FAKE_CLAUDE], env, cwd: join(r.dir, "ws", name) };
  };
  await r.mgr.restore();
  await until(() => r.sup("g2")?.state === "ready").catch((e) => { console.log(r.logs.join("\n")); throw e; });
  assert.deepEqual(launched, ["g2"]);
});

// Issue #126: 再起動の道でも、1 回の起動につき起動の option の解決（conversationLaunch）は 1 回だけ
test("#126: restartFresh と sleep → wake は、それぞれ conversationLaunch を 1 回だけ呼ぶ", async () => {
  const cfg = join(ROOT, "cfg126");
  const r = await rig([{ name: "g3", conversationId: "same3" }], { env: { CLAUDE_CONFIG_DIR: cfg } });
  const launched: string[] = [];
  (r.tui.sup as unknown as Record<string, unknown>).conversationLaunch = async (name: string) => {
    launched.push(name);
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: cfg };
    delete env.CLAUDECODE;
    return { ok: true, command: process.execPath, args: [FAKE_CLAUDE], env, cwd: join(r.dir, "ws", name) };
  };
  const dump = (e: unknown) => { console.log(r.logs.join("\n")); throw e; };
  await r.mgr.restore();
  await until(() => r.sup("g3")?.state === "ready").catch(dump);
  assert.deepEqual(launched, ["g3"]);
  await r.mgr.restartFresh("g3");
  await until(() => launched.length >= 2 && r.sup("g3")?.state === "ready").catch(dump);
  await sleep(100);
  assert.deepEqual(launched, ["g3", "g3"]);
  await r.mgr.sleep("g3");
  assert.deepEqual(launched, ["g3", "g3"]);
  await r.mgr.wake("g3");
  await until(() => launched.length >= 3 && r.sup("g3")?.state === "ready").catch(dump);
  await sleep(100);
  assert.deepEqual(launched, ["g3", "g3", "g3"]);
});
