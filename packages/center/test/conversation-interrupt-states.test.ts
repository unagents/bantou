/**
 * interrupt の返り値を、会話の状態 4 つ × Claude・Codex で、GraphQL の resolver まで通して見る（切り替え前と同じ値）。
 *   待機中 → true / 発言の直後（Codex は turn の id が決まる前）→ Claude true・Codex false（届いていない）/ 走っている最中 → true / 終わりかけ → false。
 * 偽の相手だけを起こす。Codex の「発言の直後」は、偽の app-server が turn/start の答えと turn/started を遅らせて必ず作る。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import type { ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createClaudeConversation } from "../src/agents/claude/conversation.js";
import { createCodexConversation } from "../src/agents/codex/conversation.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-interrupt-states-"));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const schema = buildSchema();
let n = 0;

function setup(kind: "claude" | "codex", env: Record<string, string> = {}) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const common = {
    session: "sess", askBroker: broker, guard, hub, budget, cwd: process.cwd(), env: { ...process.env, CODEX_HOME: join(base, "home"), ...env },
    permissionMode: "acceptEdits", addDirs: () => [], onStateChange: () => {}, onRestart: () => {}, onSessionId: () => {}, log: () => {},
  };
  const sup: ConversationSupervisor = kind === "claude"
    ? createClaudeConversation({ ...common, overrides: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } })
    : createCodexConversation({ ...common, overrides: { codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] } });
  sups.push(sup);
  const sessions = { conversationOf: (name: string) => (name === "sess" ? { supervisor: sup, hub, budget } : undefined) };
  const ctx = { services: { sessions }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;
  const interrupt = async (): Promise<unknown> => {
    const r = await execute({ schema, document: parse(`mutation { interrupt(session: "sess") }`), contextValue: ctx });
    assert.equal(r.errors, undefined);
    return (r.data as { interrupt: unknown }).interrupt;
  };
  const texts = () => hub.page("sess", { latest: true }, 200).events.flatMap((e) => (e.kind === "assistant_block" && e.block === "text" ? [e.text] : []));
  return { sup, interrupt, texts };
}

for (const kind of ["claude", "codex"] as const) {
  test(`interrupt ${kind}: 待機中（送った発言も走っている turn も無い）は true`, async () => {
    const t = setup(kind);
    assert.deepEqual(await t.sup.start(), { ok: true });
    assert.equal(await t.interrupt(), true);
  });

  test(`interrupt ${kind}: 走っている最中は true（止める指示が届く）`, async () => {
    const t = setup(kind);
    await t.sup.start();
    await t.sup.send(kind === "claude" ? "midturn" : "hold");
    if (kind === "codex") await until(() => t.texts().some((x) => x.startsWith("model=")));
    else await until(() => t.sup.state === "busy");
    assert.equal(await t.interrupt(), true);
  });

  test(`interrupt ${kind}: 終わりかけ（stop を始めた後）は false`, async () => {
    const t = setup(kind);
    await t.sup.start();
    await t.sup.send(kind === "claude" ? "midturn" : "hold");
    const stopping = t.sup.stop();
    assert.equal(await t.interrupt(), false);
    await stopping;
  });
}

test("interrupt claude: 発言の直後（busy になった直後）は true（今も、書いた時点で busy で control が出る）", async () => {
  const t = setup("claude", { FAKE_SLOW_MARK: "slow", FAKE_SLOW_MS: "5000" });
  await t.sup.start();
  await t.sup.send("slow");
  assert.equal(t.sup.state, "busy");
  assert.equal(await t.interrupt(), true);
});

test("interrupt codex: 発言の直後（turn の id が決まる前）は false（届いていない）。決まった後は true", async () => {
  const hold = join(ROOT, "turn-hold");
  writeFileSync(hold, "");
  const t = setup("codex", { FAKE_CODEX_TURN_HOLD: hold });
  await t.sup.start();
  const sent = t.sup.send("hold");
  // 偽の app-server が turn/start の答えを遅らせている間、何度試しても false
  for (let i = 0; i < 5; i++) {
    assert.equal(await t.interrupt(), false);
    await new Promise((r) => setTimeout(r, 20));
  }
  rmSync(hold);
  assert.equal(await sent, true);
  await until(() => t.texts().some((x) => x.startsWith("model=")));
  assert.equal(await t.interrupt(), true);
});
