/**
 * Issue #94: JAI の追加指示を、会話を保った再起動で効かせる（実物の remote-control の conversationLaunch → sessions → 偽の jai-session）。
 * 偽の子は、発言 `params` に、start の frame で受けた物（resume・systemPrompt・instructions）を返す。
 * 確かめる事: 新しい起動・保存だけ（動いている会話に触れない）・同じ会話の続きの起動・指示を空に戻した後の起動。発言の本文には指示を混ぜない。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createJaiAdapter } from "../src/agents/jai/adapter.js";
import { JAI_SDK_PINNED_VERSION } from "../src/agents/jai/sdk.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-jai-inst-"));
const FAKE_JAI = fileURLToPath(new URL("../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const old = { addon: process.env.JAI_ADDON_PATH, nodePath: process.env.NODE_PATH };
const initPaths = () => (createRequire(import.meta.url)("node:module") as unknown as { _initPaths(): void })._initPaths();
const cleanups: (() => Promise<unknown>)[] = [];

before(() => {
  // 固定の版を名乗る空の SDK と addon（使える種類かの判定だけに使う。会話の子は偽物）
  const nm = join(ROOT, "nm"), pkg = join(nm, "@jai-tools", "agent-sdk"), addon = join(ROOT, `jai-addon.${process.platform}-${process.arch}.node`);
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "dist", "index.js"), "export {};\n");
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: JAI_SDK_PINNED_VERSION, exports: { ".": "./dist/index.js" } }));
  writeFileSync(addon, "x");
  process.env.JAI_ADDON_PATH = addon;
  process.env.NODE_PATH = nm;
  initPaths();
});
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  if (old.addon === undefined) delete process.env.JAI_ADDON_PATH;
  else process.env.JAI_ADDON_PATH = old.addon;
  if (old.nodePath === undefined) delete process.env.NODE_PATH;
  else process.env.NODE_PATH = old.nodePath;
  initPaths();
  rmSync(ROOT, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, what: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(10);
  }
};
const count = (s: string, part: string) => s.split(part).length - 1;

function rig() {
  const dir = join(ROOT, "r1");
  mkdirSync(dir, { recursive: true });
  const logs: string[] = [];
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const supervisor = createRemoteControlSupervisor({
    config,
    log: (m: string) => void logs.push(m),
    adapters: { jai: createJaiAdapter({ log: () => {} }) },
    executables: { jai: { path: process.execPath, source: "test" } },
    wrapper: { core: createCore({ inputLocked: () => false }), tokens: createSessionTokens(), path: join(dir, "no-wrapper"), mcpUrl: () => "http://127.0.0.1:1/mcp/session" },
    mcpOf: () => ({ servers: {}, env: {}, allow: [], deny: [], coordinator: false, attached: [], skipped: [] }),
    memoryOf: () => null,
    systemInstructions: { build: (c: { session: string }) => `SYSTEM-TEXT for ${c.session}`, labels: [] },
  } as unknown as Parameters<typeof createRemoteControlSupervisor>[0]);
  const mgr = createSessionManager({
    config,
    supervisor,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    centerStore: createJsonObjectStore(join(dir, "center-settings.json"), () => {}),
    log: (m: string) => void logs.push(m),
    waitMs: 0,
    namedAgentInfo: (id: string) => (id === "claude" || id === "jai" ? { kind: id, name: id, isDefault: true } : null),
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], jaiPath: process.execPath, jaiPrefixArgs: [FAKE_JAI] },
  } as unknown as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
    await supervisor.shutdown().catch(() => {});
  });
  return { mgr, logs };
}

test("#94: JAI の追加指示は、保存だけでは動いている会話に触れず、再起動で同じ会話 id・履歴のまま最初の start の systemPrompt に載る。空に戻すと古い指示は残らない", { timeout: 60_000 }, async () => {
  const { mgr, logs } = rig();
  const NAME = "j94";
  const SYSTEM = `SYSTEM-TEXT for ${NAME}`;
  const conv = () => mgr.conversationOf?.(NAME);
  const events = () => conv()?.hub.page(NAME, { latest: true }, 200).events ?? [];
  const params = () =>
    events()
      .flatMap((e) => (e.kind === "assistant_block" && e.block === "text" ? [e.text] : []))
      .filter((x) => x.startsWith("{"))
      .map((x) => JSON.parse(x) as { resume: string | null; systemPrompt: string | null; instructions: string | null });
  const ask = async () => {
    const n = params().length;
    await until(() => conv()?.supervisor?.state === "ready", `ready\n${logs.join("\n")}`);
    assert.equal(await mgr.conversationSend?.(NAME, "params"), true);
    await until(() => params().length === n + 1, "params の返事");
    return params()[n]!;
  };
  const restart = async () => {
    const before = conv()?.supervisor;
    await mgr.restartSession(NAME);
    await until(() => conv()?.supervisor !== undefined && conv()?.supervisor !== before && conv()?.supervisor?.state === "ready", `再起動\n${logs.join("\n")}`);
  };

  // 1. 新しい起動: 共通の追加指示が、最初の start の systemPrompt に載る（instructions の口は使わない）
  await mgr.updateCenterSettings({ instructions: "COMMON-V1" });
  await mgr.create({ name: NAME, agent: "jai" });
  const p1 = await ask();
  assert.equal(p1.resume, null);
  assert.equal(p1.instructions, null);
  assert.ok(p1.systemPrompt?.startsWith(SYSTEM), `system 指示が先頭: ${p1.systemPrompt}`);
  assert.equal(count(p1.systemPrompt ?? "", "COMMON-V1"), 1, `共通の指示は 1 回: ${p1.systemPrompt}`);
  const id = conv()?.supervisor?.sessionId;
  assert.ok(id, "会話の id が在る");

  // 2. 保存だけ: 動いている会話は止めない（同じ supervisor のまま、start で受けた指示も前のまま）
  const running = conv()?.supervisor;
  await mgr.updateSettings(NAME, { instructions: "USER-V1" });
  assert.equal(conv()?.supervisor, running);
  assert.equal(running?.state, "ready");
  const p2 = await ask();
  assert.equal(p2.systemPrompt, p1.systemPrompt);

  // 3. 再起動: 同じ会話 id の続き（resume）で、最新の指示が載る。重複しない。履歴は残る
  await restart();
  assert.equal(conv()?.supervisor?.sessionId, id);
  const p3 = await ask();
  assert.equal(p3.resume, id);
  assert.equal(p3.instructions, null);
  assert.ok(p3.systemPrompt?.startsWith(SYSTEM), `system 指示が先頭: ${p3.systemPrompt}`);
  assert.equal(count(p3.systemPrompt ?? "", SYSTEM), 1);
  assert.equal(count(p3.systemPrompt ?? "", "COMMON-V1"), 1, `共通の指示は 1 回: ${p3.systemPrompt}`);
  assert.equal(count(p3.systemPrompt ?? "", "USER-V1"), 1, `session の指示は 1 回: ${p3.systemPrompt}`);
  assert.equal(params().length, 3, "再起動の前の履歴が残る");

  // 4. 書き換え → 再起動: 古い文面は残らない
  await mgr.updateSettings(NAME, { instructions: "USER-V2" });
  await restart();
  const p4 = await ask();
  assert.equal(p4.resume, id);
  assert.equal(count(p4.systemPrompt ?? "", "USER-V2"), 1);
  assert.equal(count(p4.systemPrompt ?? "", "USER-V1"), 0);

  // 5. 空に戻す → 再起動: 利用者の指示は 1 つも残らない（system 指示だけ）
  await mgr.updateSettings(NAME, { instructions: "" });
  await mgr.updateCenterSettings({ instructions: "" });
  await restart();
  assert.equal(conv()?.supervisor?.sessionId, id);
  const p5 = await ask();
  assert.equal(p5.resume, id);
  assert.equal(p5.systemPrompt, SYSTEM);
  assert.equal(p5.instructions, null);
  assert.equal(params().length, 5, "履歴は最初から残る");

  // 発言の本文に指示は混ざらない（利用者の発言は params だけ）
  const said = events().flatMap((e) => (e.kind === "user_message" ? [e.text] : []));
  assert.deepEqual([...new Set(said)], ["params"]);
  assert.ok(!said.some((t) => /COMMON-V1|USER-V[12]|SYSTEM-TEXT/.test(t)));
});
