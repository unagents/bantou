/**
 * X4: sessions で codex の会話の session を codex の supervisor（app-server）に振り分ける。
 * 偽の `codex app-server`（test/fixtures/fake-codex-conversation.mjs）と偽の claude（fake-claude-supervisor.mjs）だけで動かす。
 * codex の確かめ（probeAgents）は、test の dir に置いた版を答えるだけの偽の codex を PATH に足して通す。本物の claude・codex は起こさない。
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
import { codexAppServerOf, codexPermissionOf, codexTrusts, readCodexTrustedProjects, readCodexWorkspaceWriteNetworkAccess } from "../src/conversation/codex-launch.js";
import { createTrustStore, runLaunchGate } from "../src/conversation/launch-gate.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-x4-"));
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

function fakeTui() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const base = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      calls.push(`start:${n}`);
      return { ...map.get(n)! };
    },
    stop: async (n: string) => ({ ...map.get(n) }),
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as Record<string | symbol, unknown>;
  // 他の口（setInstructions・setAgent 等）は何もしない
  const sup = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

let n = 0;
function rig(extra: Record<string, unknown> = {}) {
  const dir = join(ROOT, `r${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const tui = fakeTui();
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
    ...extra,
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  });
  const events = (name: string) => mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? [];
  const texts = (name: string) => events(name).map((e) => (e as { text?: string }).text ?? "");
  const sup = (name: string) => mgr.conversationOf?.(name)?.supervisor;
  const saved = (name: string): SavedSession | undefined => {
    const all = ["sessions.json", "agent-sessions.json"].flatMap((f) => (existsSync(join(dir, f)) ? (JSON.parse(readFileSync(join(dir, f), "utf8")) as SavedSession[]) : []));
    return all.find((s) => s.name === name);
  };
  return { mgr, tui, logs, events, texts, sup, dir, saved };
}

test("X4 codex の会話の session を create すると codex の supervisor（app-server）で起き、発言・応答が hub に入る。TUI の start は呼ばれない", async () => {
  const r = rig();
  await r.mgr.create({ name: "cx1", agent: "codex" });
  await until(() => r.sup("cx1")?.state === "ready");
  assert.equal(r.sup("cx1")?.sessionId, "th-1", "sessionId は codex の thread id");
  assert.ok(r.sup("cx1")?.capabilities, "契約の能力（HandleCapabilities）が在る");
  assert.equal(r.mgr.conversationInputLocked?.("cx1"), false);
  assert.equal(await r.mgr.conversationSend?.("cx1", "こんにちは"), true);
  await until(() => r.texts("cx1").includes("echo こんにちは"));
  assert.ok(r.events("cx1").some((e) => e.kind === "user_message"));
  // turn の途中（hold）でも状態は busy → ready へ戻る前に止められる
  await until(() => r.sup("cx1")?.state === "ready");
  assert.equal(await r.mgr.conversationSend?.("cx1", "hold"), true);
  await until(() => r.texts("cx1").some((t) => t.startsWith("model=")));
  assert.deepEqual(r.tui.calls, []);
  const saved = r.saved("cx1")!;
  assert.equal(saved.conversation, true, "codex にも印が付く");
  assert.equal(saved.agent, "codex");
  // thread id は記録の conversationId に入る（起こし直し・眠りからの起こし・restore の thread/resume に使う）
  await until(() => r.saved("cx1")?.conversationId === "th-1");
  await r.mgr.delete("cx1");
});

test("X4 claude の会話の session は今のまま claude の supervisor（capabilities が在る）", async () => {
  const r = rig();
  await r.mgr.create({ name: "cl1" });
  await until(() => r.sup("cl1")?.state === "ready");
  assert.notEqual(r.sup("cl1")?.capabilities, null);
  assert.notEqual(r.sup("cl1")?.sessionId, "th-1");
  assert.deepEqual(r.tui.calls, []);
  await r.mgr.delete("cl1");
});

test("X4 眠り → 起こしで thread/resume（同じ thread id で戻る）。TUI の start は呼ばれない", async () => {
  const r = rig();
  await r.mgr.create({ name: "cx2", agent: "codex" });
  await until(() => r.sup("cx2")?.state === "ready");
  await r.mgr.sleep("cx2");
  assert.equal(r.sup("cx2"), undefined);
  await r.mgr.wake("cx2");
  await until(() => r.sup("cx2")?.state === "ready" && r.texts("cx2").includes("resumed th-1"));
  assert.equal(r.sup("cx2")?.sessionId, "th-1");
  assert.deepEqual(r.events("cx2").filter((e) => e.kind === "divider").map((e) => (e as { reason?: string }).reason), ["wake"]);
  assert.deepEqual(r.tui.calls, []);
  await r.mgr.delete("cx2");
});

test("X4 setAgent で claude → codex（眠りの session）にした後の起動は codex の supervisor", async () => {
  const r = rig();
  await r.mgr.create({ name: "sw1" });
  await until(() => r.sup("sw1")?.state === "ready");
  await r.mgr.sleep("sw1");
  const res = await r.mgr.setAgent("sw1", "codex", { acknowledgeNewConversation: true, refusal: () => null });
  assert.equal(res.changed, true);
  await r.mgr.wake("sw1");
  await until(() => r.sup("sw1")?.state === "ready");
  assert.ok(r.sup("sw1")?.capabilities, "codex の supervisor");
  assert.equal(r.sup("sw1")?.sessionId, "th-1", "種類が替わったので新しい thread（resume しない）");
  assert.equal(r.texts("sw1").includes("resumed th-1"), false);
  assert.deepEqual(r.tui.calls, []);
  await r.mgr.delete("sw1");
});

test("X4 conversationView=false は読み捨て: codex の session も常に会話の道で起こし、端末は起こさない（0.1.102）", async () => {
  const r = rig();
  // conversationView=false の設定でも、会話の印が付いて会話の道で起きる
  const dir = join(ROOT, `plain${++n}`);
  const tui = fakeTui();
  const mgr = createSessionManager({
    config: parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json")),
    supervisor: tui.sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    centerStore: createJsonObjectStore(join(dir, "center-settings.json"), () => {}),
    log: () => {},
    waitMs: 0,
    conversation: { codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] },
  } as Parameters<typeof createSessionManager>[0]);
  await mgr.create({ name: "px1", agent: "codex" });
  assert.deepEqual(tui.calls, []);
  assert.equal(mgr.isConversationSession?.("px1"), true);
  await mgr.stop("px1").catch(() => {});
  void r;
});

test("X4 codex の起動の中身: 型付きの option から app-server に渡す -c と model を作る（argv は読み直さない。Issue #126）。permission mode の写し", () => {
  // TUI だけの key（tui.*・check_for_update_on_startup）は option を作る側（tui/launch.ts）が入れない
  const options = { kind: "codex" as const, model: "gpt-5", config: ["shell_environment_policy.filters={}", 'developer_instructions="d"', "mcp_servers.bantou={}"] };
  assert.deepEqual(codexAppServerOf(undefined), { extraArgs: [] });
  assert.deepEqual(codexAppServerOf(options), { extraArgs: ["-c", "shell_environment_policy.filters={}", "-c", 'developer_instructions="d"', "-c", "mcp_servers.bantou={}"], model: "gpt-5" });
  assert.deepEqual(codexPermissionOf("auto"), { approvalPolicy: "on-request", sandbox: "workspace-write" });
  assert.deepEqual(codexPermissionOf("default"), { approvalPolicy: "untrusted", sandbox: "workspace-write" });
});

test("X4 関門: codex は CODEX_HOME の config.toml の projects の信頼を読み、無ければ center の記録で判定し、持ち主は確かめない", async () => {
  const home = join(ROOT, "codex-home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.toml"), 'model = "x"\n[projects."/srv/trusted"]\ntrust_level = "trusted"\n[projects."/srv/other"]\ntrust_level = "untrusted"\n');
  const t = readCodexTrustedProjects(home);
  assert.equal(codexTrusts(t, "/srv/trusted/sub"), true);
  assert.equal(codexTrusts(t, "/srv/other"), false);
  assert.equal(readCodexTrustedProjects(join(ROOT, "none")).size, 0);
  const asked: string[] = [];
  const broker = { requestGate: async (q: { toolName: string; description: string }) => (asked.push(`${q.toolName} ${q.description}`), "allow" as const) };
  const store = createTrustStore(join(ROOT, "trust.json"));
  const ok = await runLaunchGate({ agent: "codex", configDir: home, cwd: "/srv/trusted/a", resumeSessionId: "th-1", agentTrusts: (d) => codexTrusts(t, d), checkOwner: false, agentLabel: "codex", store, broker });
  assert.deepEqual(ok, { ok: true });
  assert.deepEqual(asked, []);
  const ok2 = await runLaunchGate({ agent: "codex", configDir: home, cwd: "/srv/other", agentTrusts: (d) => codexTrusts(t, d), checkOwner: false, agentLabel: "codex", store, broker });
  assert.deepEqual(ok2, { ok: true });
  assert.equal(asked.length, 1);
  assert.ok(asked[0]!.includes("codex を起こしますか"));
  // 2 回目は center の記録で信頼済み
  await runLaunchGate({ agent: "codex", configDir: home, cwd: "/srv/other", agentTrusts: (d) => codexTrusts(t, d), checkOwner: false, store, broker });
  assert.equal(asked.length, 1);
});

test("R35 M3 codex の最初の発言は turn/start の結果で確定する: 失敗したら onFirstMessage(false)（引継ぎが残る）、成功したら released", async () => {
  const calls: string[] = [];
  const startup = { begin: (n: string) => void calls.push(`begin:${n}`), abort: (n: string) => void calls.push(`abort:${n}`), release: (n: string) => void calls.push(`release:${n}`), onUnlocked: () => {}, finish: () => {}, pending: () => false };
  const r = rig({ startup });
  await r.mgr.create({ name: "cf1", agent: "codex" });
  await until(() => r.sup("cf1")?.state === "ready");
  await r.mgr.restartFresh("cf1", { prompt: "turn-fail", settle: () => {} });
  await until(() => r.events("cf1").some((e) => (e as { code?: string }).code === "turn_start_failed"));
  await until(() => calls.includes("abort:cf1"));
  assert.ok(!calls.includes("release:cf1"), "turn/start が失敗したのに「渡った」としない");
  calls.length = 0;
  await r.mgr.restartFresh("cf1", { prompt: "ok", settle: () => {} });
  await until(() => calls.includes("release:cf1"));
  assert.ok(!calls.includes("abort:cf1"));
  await r.mgr.delete("cf1");
});

test("R35 L7 readCodexWorkspaceWriteNetworkAccess: [sandbox_workspace_write] の table・dotted key を読み、無ければ undefined（codex の既定）", () => {
  const home = join(ROOT, "nethome");
  mkdirSync(home, { recursive: true });
  const w = (s: string) => writeFileSync(join(home, "config.toml"), s);
  w(`model = "x"\n[sandbox_workspace_write]\nwritable_roots = ["/a"]\nnetwork_access = true # 開ける\n[projects."/p"]\nnetwork_access = false\n`);
  assert.equal(readCodexWorkspaceWriteNetworkAccess(home), true);
  w(`sandbox_workspace_write.network_access = true\n`);
  assert.equal(readCodexWorkspaceWriteNetworkAccess(home), true);
  w(`[sandbox_workspace_write]\nnetwork_access = false\n`);
  assert.equal(readCodexWorkspaceWriteNetworkAccess(home), false);
  w(`[other]\nnetwork_access = true\n`);
  assert.equal(readCodexWorkspaceWriteNetworkAccess(home), undefined);
  assert.equal(readCodexWorkspaceWriteNetworkAccess(join(ROOT, "none")), undefined);
});

test("conversationView を省略した設定（既定）で create すると、claude と codex の session に会話の印が付く", async () => {
  const dir = join(ROOT, `dflt${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
  assert.equal(config.conversationView, true);
  const r = rig({ config });
  await r.mgr.create({ name: "d-cl" });
  await r.mgr.create({ name: "d-cx", agent: "codex" });
  assert.equal(r.saved("d-cl")?.conversation, true);
  assert.equal(r.saved("d-cx")?.conversation, true);
  assert.deepEqual(r.tui.calls, []);
  await r.mgr.delete("d-cl");
  await r.mgr.delete("d-cx");
});
