/**
 * JAI の adapter・起動の組み立て・会話の作り方（src/agents/jai/adapter.ts・launch.ts・conversation.ts）と、記述表への登録の test。
 * 起こすのは偽の会話の子（fixtures/fake-jai-session.mjs）だけ。一時の dir は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createJaiAdapter, JAI_CAPABILITIES } from "../src/agents/jai/adapter.js";
import { createJaiConversation } from "../src/agents/jai/conversation.js";
import { jaiStartOf } from "../src/agents/jai/launch.js";
import { agentDescriptors, conversationFactoryFor, descriptorOf } from "../src/agents/registry.js";
import type { LaunchInput } from "../src/agents/types.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-jai-adapter-"));
const FAKE = fileURLToPath(new URL("../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});

const input = (extra: Partial<LaunchInput> = {}): LaunchInput => ({
  session: "sess",
  cwd: ROOT,
  mode: { kind: "new" },
  mcp: {},
  secretEnv: {},
  home: { id: "default", env: {}, dir: ROOT },
  cols: 80,
  rows: 24,
  host: { hookUrl: () => null, log: () => {} },
  ...extra,
});

test("jai launch: start の中身は型付きの option に載る（argv には入れない。Issue #126）。空の指示・付けない MCP は載せない", async () => {
  const bantou = { type: "http", url: "http://127.0.0.1:1/mcp" };
  assert.deepEqual(jaiStartOf(input()), {});
  assert.deepEqual(jaiStartOf(input({ systemInstructions: "  ", userInstructions: "", mcp: { "bantou-messenger": bantou } as unknown as LaunchInput["mcp"] })), {});
  assert.deepEqual(jaiStartOf(input({ model: "jai-a", systemInstructions: "指示", mcp: { bantou } as unknown as LaunchInput["mcp"] })), { model: "jai-a", instructions: "指示", mcp: { bantou } });
  const plan = await createJaiAdapter({ log: () => {} }).buildLaunch(input({ model: "jai-a", systemInstructions: "指示" }), { path: "/x/jai-tui" }, {});
  assert.deepEqual(plan.args, []);
  assert.deepEqual(plan.options, { kind: "jai", start: { model: "jai-a", instructions: "指示" } });
});

test("jai adapter: buildLaunch は指示と MCP を start に載せ、display に本文を出さない。messenger の MCP は付けない", async () => {
  const a = createJaiAdapter({ log: () => {} });
  const plan = await a.buildLaunch(
    input({
      model: "jai-b",
      agentConfig: { agent: "ag-1", project: "p1" },
      systemInstructions: "SYSTEM-BODY",
      userInstructions: "USER-BODY",
      mcp: { bantou: { type: "http", url: "http://127.0.0.1:1/mcp" }, "bantou-messenger": { type: "http", url: "http://127.0.0.1:1/m" } } as unknown as LaunchInput["mcp"],
      configEnv: { FROM_CONFIG: "1" },
      secretEnv: { BANTOU_SESSION_TOKEN: "tok" },
    }),
    { path: "/x/jai-tui" },
    { BASE: "1" },
  );
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.command, "/x/jai-tui");
  // start の中身は argv でなく型付きの option に載る（Issue #126）
  assert.deepEqual(plan.args, []);
  assert.equal(plan.options?.kind, "jai");
  const start = (plan.options?.kind === "jai" ? plan.options.start : {}) as { model?: string; agent?: unknown; project?: unknown; instructions?: string; mcp?: Record<string, unknown> };
  assert.equal(start.model, "jai-b");
  // 保存済みの agentConfig に古い鍵（agent・project）が残っていても読まない（agent は supervisor の固定の id、project は渡さない）
  assert.equal(start.agent, undefined);
  assert.equal(start.project, undefined);
  assert.deepEqual(plan.display, ["/x/jai-tui", "model=jai-b"]);
  assert.equal(start.instructions, "SYSTEM-BODY\n\nUSER-BODY");
  assert.deepEqual(Object.keys(start.mcp ?? {}), ["bantou"]);
  assert.equal(plan.env.BASE, "1");
  assert.equal(plan.env.FROM_CONFIG, "1");
  assert.equal(plan.env.BANTOU_SESSION_TOKEN, "tok");
  const shown = plan.display.join(" ");
  assert.ok(!shown.includes("SYSTEM-BODY") && !shown.includes("USER-BODY") && !shown.includes("tok"));
  assert.equal(plan.hasInstructions, true);
});

test("jai adapter: 置き場・続き・端末向けの口", async () => {
  const a = createJaiAdapter({ log: () => {}, resolve: async () => ({ ok: false, reason: "無い" }) });
  assert.equal(a.id, "jai");
  assert.deepEqual(a.defaultHome({ HOME: "/h" }), { id: "default", env: {}, dir: join("/h", ".config", "jai-tui") });
  // 橋（jai-io の paths）と同じ順: XDG_CONFIG_HOME が空でなければそれ、無ければ HOME/.config
  assert.deepEqual(a.defaultHome({ HOME: "/h", XDG_CONFIG_HOME: "/x" }), { id: "default", env: {}, dir: join("/x", "jai-tui") });
  assert.deepEqual(a.defaultHome({ HOME: "/h", XDG_CONFIG_HOME: "" }), { id: "default", env: {}, dir: join("/h", ".config", "jai-tui") });
  assert.equal(await a.resolveExecutable({}), null);
  const home = a.defaultHome({ HOME: "/h" });
  assert.equal(await a.canResume({ cwd: ROOT, home }), false);
  assert.equal(await a.canResume({ cwd: ROOT, home, conversationId: "c1" }), true);
  assert.equal(a.canPassPrompt("x".repeat(1_000_000), "linux"), true);
  assert.equal(a.resumeFailed({ elapsedMs: 1, ready: false, screenBlocked: false }), false);
  assert.equal(a.createSignals, undefined);
  assert.equal(a.enqueueNotice, undefined);
});

test("記述表: jai が 3 件目に在り、会話の作り方を持ち、login は扱わない", () => {
  assert.deepEqual(agentDescriptors().map((d) => d.id), ["claude", "codex", "jai"]);
  const d = descriptorOf("jai");
  assert.ok(d);
  assert.equal(d.capabilities, JAI_CAPABILITIES);
  assert.equal(d.capabilities.conversation, true);
  assert.equal(d.login, null);
  assert.notEqual(d.probe, null);
  assert.equal(conversationFactoryFor("jai"), createJaiConversation);
});

test("jai conversation: 記述表の作り方で偽の橋を起こすと ready になり、会話の id が知らされる", async () => {
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, "g1", s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const ids: string[] = [];
  const s = createJaiConversation({
    session: "sess",
    askBroker: createAskBroker({ session: "sess", hub }),
    guard,
    hub,
    budget,
    launch: { command: "jai-tui-not-used", args: [], options: { kind: "jai", start: { agent: "ag-1", model: "jai-a" } } },
    cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: "normal" },
    permissionMode: "default",
    addDirs: () => [],
    onStateChange: () => {},
    onRestart: () => {},
    onSessionId: (id) => ids.push(id),
    log: () => {},
    overrides: { jaiPath: process.execPath, jaiPrefixArgs: [FAKE] },
  });
  sups.push(s);
  const r = await s.start();
  assert.deepEqual(r, { ok: true });
  assert.equal(s.state, "ready");
  assert.ok(s.sessionId);
  assert.deepEqual(ids, [s.sessionId]);
  await s.stop();
  assert.equal(s.state, "stopped");
});
