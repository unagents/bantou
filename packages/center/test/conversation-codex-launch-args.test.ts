/**
 * 会話の道の codex の起動（実物の remote-control の conversationLaunch → sessions → 偽の `codex app-server`）。
 * 旧 agents-codex-supervisor.test の「MCP・system 指示を codex の形で渡す」「id が分からない続きは新しい会話にする」を、会話の道で確かめる。
 * 偽の app-server は FAKE_CODEX_REC に、受けた引数（argv）と thread/start・thread/resume を 1 行ずつ足す。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-cx-args-"));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const oldPath = process.env.PATH;
const oldRec = process.env.FAKE_CODEX_REC;
const cleanups: (() => Promise<unknown>)[] = [];
before(() => {
  mkdirSync(join(ROOT, "bin"), { recursive: true });
  writeFileSync(join(ROOT, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  process.env.PATH = `${join(ROOT, "bin")}:${oldPath}`;
});
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  process.env.PATH = oldPath;
  if (oldRec === undefined) delete process.env.FAKE_CODEX_REC;
  else process.env.FAKE_CODEX_REC = oldRec;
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

const USER_KEY = "user-key-5f3a91";
const MEM_KEY = "mem-key-77c2d0";
let n = 0;
function rig(sameDir?: string) {
  const dir = sameDir ?? join(ROOT, `r${++n}`);
  mkdirSync(dir, { recursive: true });
  const recFile = join(dir, "codex-rec.jsonl");
  process.env.FAKE_CODEX_REC = recFile;
  const logs: string[] = [];
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const tokens = createSessionTokens();
  const supervisor = createRemoteControlSupervisor({
    config,
    log: (m) => void logs.push(m),
    adapters: { codex: createCodexAdapter({ log: () => {} }) },
    executables: { codex: { path: join(ROOT, "bin", "codex"), source: "test" } },
    wrapper: { core: createCore({ inputLocked: () => false }), tokens, path: join(dir, "no-wrapper"), mcpUrl: () => "http://127.0.0.1:1/mcp/session" },
    mcpOf: () => ({
      servers: {
        "user-x": { type: "http", url: "http://127.0.0.1:1/user", headers: { "X-Key": "${BANTOU_MCP_SECRET_0}" } },
        "bantou-messenger": { type: "stdio", command: "npx", args: ["messenger"] },
      },
      env: { BANTOU_MCP_SECRET_0: USER_KEY },
      allow: [],
      deny: [],
      coordinator: false,
      attached: [],
      skipped: [],
    }),
    memoryOf: () => ({ type: "http", url: "http://127.0.0.1:1/memory", headers: { Authorization: `Bearer ${MEM_KEY}` } }),
    systemInstructions: { build: (c) => `SYSTEM-TEXT for ${c.session} memory=${c.memory} resession=${c.resession}`, labels: [] },
  } as Parameters<typeof createRemoteControlSupervisor>[0]);
  const mgr = createSessionManager({
    config,
    supervisor,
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
    await supervisor.shutdown().catch(() => {});
  });
  const recs = () => (existsSync(recFile) ? readFileSync(recFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { method: string; threadId: string | null; argv: string[] }) : []);
  return { mgr, logs, recs, dir, sup: (name: string) => mgr.conversationOf?.(name)?.supervisor };
}

test("会話の道の codex: MCP（mcp_servers.*）と system 指示（developer_instructions）が codex の形で app-server の引数に渡る。鍵は引数・log に出ない。bantou-messenger は付けない", async () => {
  const r = rig();
  await r.mgr.create({ name: "ca1", agent: "codex" });
  await until(() => r.recs().length >= 1);
  const argv = r.recs()[0]!.argv;
  assert.equal(argv[0], "app-server");
  const all = argv.join("\n");
  for (const k of ["bantou", "memory", "user-x"]) assert.ok(all.includes(`mcp_servers.${k}=`), `mcp_servers.${k} が渡る: ${all}`);
  assert.ok(!/mcp_servers\.bantou[-_]messenger/.test(all), "bantou-messenger は付けない");
  assert.ok(argv.some((a, i) => a === "-c" && argv[i + 1]?.startsWith("developer_instructions=") && argv[i + 1]!.includes("SYSTEM-TEXT for ca1 memory=true resession=true")), `developer_instructions が渡る: ${all}`);
  for (const secret of [USER_KEY, MEM_KEY]) {
    assert.ok(!all.includes(secret), "引数に鍵が出ない");
    assert.ok(!r.logs.join("\n").includes(secret), "log に鍵が出ない");
  }
  assert.ok(!argv.some((a) => /^(tui\.|check_for_update_on_startup)/.test(a)), "TUI だけの設定は渡さない");
  await r.mgr.delete("ca1");
});

test("#126 会話の道の codex: 新規・設定変更後の再開で、許可の方式と参照フォルダは起動の組み立て（resolveCapLaunchOptions）が決めた値で provider に渡る", async () => {
  const r = rig();
  const refA = join(r.dir, "ref-a");
  const refB = join(r.dir, "ref-b");
  mkdirSync(refA, { recursive: true });
  mkdirSync(refB, { recursive: true });
  type Rec = { method: string; threadId: string | null; policy?: { approvalPolicy?: string; sandbox?: string; writableRoots?: string[] } };
  const recs = () => r.recs() as unknown as Rec[];
  await r.mgr.create({ name: "cc1", agent: "codex", permissionMode: "default", settings: { addDirs: [refA] } });
  await until(() => recs().length >= 1);
  const first = recs()[0]!;
  assert.equal(first.method, "thread/start");
  assert.equal(first.policy?.approvalPolicy, "untrusted");
  assert.equal(first.policy?.sandbox, "workspace-write");
  assert.deepEqual(first.policy?.writableRoots, [refA]);
  await until(() => r.sup("cc1")?.state === "ready");
  const file = join(r.dir, "agent-sessions.json");
  await until(() => (JSON.parse(readFileSync(file, "utf8")) as SavedSession[]).some((s) => s.name === "cc1" && s.conversationId === "th-1"));
  // 設定変更（参照フォルダの差し替え）の後に止めて、同じ会話の続きで起こす
  await r.mgr.updateSettings("cc1", { addDirs: [refB] });
  await r.mgr.stop("cc1");
  const before = recs().length;
  await r.mgr.restartSession("cc1");
  await until(() => recs().length > before);
  const again = recs()[before]!;
  assert.equal(again.method, "thread/resume");
  assert.equal(again.threadId, "th-1");
  assert.equal(again.policy?.approvalPolicy, "untrusted");
  assert.deepEqual(again.policy?.writableRoots, [refB]);
  await r.mgr.delete("cc1");
});

test("会話の道の codex: 会話の id が分からない続き（center の restore）は resume せず新しい会話（thread/start）で起きる。id が在れば thread/resume", async () => {
  const r = rig();
  await r.mgr.create({ name: "cb1", agent: "codex" });
  await until(() => r.sup("cb1")?.state === "ready");
  const file = join(r.dir, "agent-sessions.json");
  const read = () => JSON.parse(readFileSync(file, "utf8")) as SavedSession[];
  await until(() => read().some((s) => s.name === "cb1" && s.conversationId === "th-1"));
  // center が落ちて、記録に会話の id が無い（id が分からない）まま再び起きる
  await r.mgr.stop("cb1");
  const noId = read();
  for (const s of noId) { delete s.conversationId; delete s.userStopped; } // center が落ちた形（stop は止めた印を残すので外す。落ちただけなら印は無い）
  writeFileSync(file, JSON.stringify(noId));
  const before = r.recs().length;
  const r2 = rig(r.dir);
  await r2.mgr.restore();
  await until(() => r2.recs().length > before);
  assert.deepEqual(r2.recs().slice(before).map((x) => x.method), ["thread/start"], "id が分からない続きは新しい会話（resume しない）");
  await until(() => r2.sup("cb1")?.state === "ready");
  await until(() => read().some((s) => s.name === "cb1" && s.conversationId === "th-1"));
  // id が在れば thread/resume
  await r2.mgr.stop("cb1");
  const withId = read();
  for (const s of withId) { s.conversationId = "th-9"; delete s.userStopped; }
  writeFileSync(file, JSON.stringify(withId));
  const mid = r2.recs().length;
  const r3 = rig(r.dir);
  await r3.mgr.restore();
  await until(() => r3.recs().length > mid);
  const last = r3.recs().slice(mid)[0]!;
  assert.equal(last.method, "thread/resume");
  assert.equal(last.threadId, "th-9");
});
