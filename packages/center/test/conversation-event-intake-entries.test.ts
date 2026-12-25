/**
 * claude・codex・jai の会話の入口（createClaudeConversation・createCodexConversation・createJaiConversation）から 1 turn を流し、
 * event が同じ形（at・sessionId 付き）で hub に 1 回だけ入ることを見る（#198）。起こすのは偽の相手だけ。
 * 一時の dir は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import type { ConversationHub } from "../src/conversation/conversation-hub.js";
import type { NormalizedOutput } from "../src/conversation/normalize.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createClaudeConversation } from "../src/agents/claude/conversation.js";
import { createCodexConversation } from "../src/agents/codex/conversation.js";
import { createJaiConversation } from "../src/agents/jai/conversation.js";
import { jaiLaunchArgs } from "../src/agents/jai/launch.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-event-intake-entries-"));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const FAKE_JAI = fileURLToPath(new URL("../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});
const until = async (f: () => boolean, ms = 10000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

type Stamped = { kind: string; at?: unknown; sessionId?: unknown; toolUseId?: unknown };
type Kind = "claude" | "codex" | "jai";

function setup(kind: Kind) {
  const base = join(ROOT, kind);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const real = createConversationHub({ budget });
  // hub へ入った物（push の引数）をそのまま覚える
  const pushed: Stamped[] = [];
  // hub へ入った進行中の差分（partial）
  const partials: unknown[] = [];
  const hub = new Proxy(real, {
    get(t, k) {
      if (k !== "push") return Reflect.get(t, k, t);
      return (session: string, output: NormalizedOutput | NormalizedOutput[]) => {
        for (const o of Array.isArray(output) ? output : [output]) {
          if (o.type === "event") pushed.push(o.event as Stamped);
          else partials.push(o.partial);
        }
        return t.push(session, output);
      };
    },
  }) as ConversationHub;
  const common = {
    session: "sess", askBroker: createAskBroker({ session: "sess", hub }), guard, hub, budget, cwd: process.cwd(),
    permissionMode: "default", addDirs: () => [], onStateChange: () => {}, onRestart: () => {}, onSessionId: () => {}, log: () => {},
  };
  const sup: ConversationSupervisor =
    kind === "claude" ? createClaudeConversation({ ...common, env: { ...process.env }, overrides: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } })
    : kind === "codex" ? createCodexConversation({ ...common, env: { ...process.env, CODEX_HOME: join(base, "home") }, overrides: { codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] } })
    : createJaiConversation({ ...common, env: { ...process.env, FAKE_MODE: "normal" }, launch: { command: "jai-tui-not-used", args: jaiLaunchArgs({ agent: "ag-1", model: "jai-a" }) }, overrides: { jaiPath: process.execPath, jaiPrefixArgs: [FAKE_JAI] } });
  sups.push(sup);
  const stored = () => real.page("sess", { latest: true }, 200).events as unknown as Stamped[];
  return { sup, pushed, partials, stored };
}

for (const kind of ["claude", "codex", "jai"] as const) {
  test(`${kind}: 入口から 1 turn を流すと、event は at・sessionId 付きで hub に 1 回だけ入る`, async () => {
    const t = setup(kind);
    const t0 = Date.now();
    assert.deepEqual(await t.sup.start(), { ok: true });
    await t.sup.send("hello");
    await until(() => t.stored().some((e) => e.kind === "turn_end"));
    const t1 = Date.now();
    const sid = t.sup.sessionId;
    assert.ok(sid);
    // hub へ入る時点で、どの event も at・sessionId を持つ
    for (const e of t.pushed) {
      assert.equal(typeof e.at, "number", `${e.kind} の at`);
      assert.equal(typeof e.sessionId, "string", `${e.kind} の sessionId`);
    }
    // turn の終わりは 1 回だけ入り、hub の中の物と at・sessionId が同じ（付け直しが無い）
    const pushedEnds = t.pushed.filter((e) => e.kind === "turn_end");
    const storedEnds = t.stored().filter((e) => e.kind === "turn_end");
    assert.equal(pushedEnds.length, 1);
    assert.equal(storedEnds.length, 1);
    assert.equal(storedEnds[0].at, pushedEnds[0].at);
    assert.equal(storedEnds[0].sessionId, pushedEnds[0].sessionId);
    // 応答と turn の終わりは、今の会話の id と、この turn の間の時刻を持つ
    const body = t.stored().filter((e) => e.kind === "assistant_block" || e.kind === "turn_end");
    assert.ok(body.some((e) => e.kind === "assistant_block"));
    for (const e of body) {
      assert.equal(e.sessionId, sid, `${e.kind} の sessionId`);
      assert.ok(typeof e.at === "number" && e.at >= t0 && e.at <= t1, `${e.kind} の at`);
    }
    await t.sup.stop();
  });
}

// 道具を 1 つ使う turn の発言（偽の相手ごと）
const TOOL_TURN: Record<Kind, string> = { claude: "intake-tool", codex: "intake-tool", jai: "tool" };

for (const kind of ["claude", "codex", "jai"] as const) {
  // partial の確認は jai だけ（claude・codex の道は基点の時点から partial を center の取り込みへ渡さない。#198 の対象外）
  test(`${kind}: 道具を使う turn で、tool_call・tool_result は hub に 1 回だけ入る${kind === "jai" ? "（partial も hub へ届く）" : ""}`, async () => {
    const t = setup(kind);
    assert.deepEqual(await t.sup.start(), { ok: true });
    await t.sup.send(TOOL_TURN[kind]);
    await until(() => t.stored().some((e) => e.kind === "turn_end"));
    for (const where of [t.pushed, t.stored()]) {
      const calls = where.filter((e) => e.kind === "tool_call");
      const results = where.filter((e) => e.kind === "tool_result");
      assert.equal(calls.length, 1, "tool_call の数");
      assert.equal(results.length, 1, "tool_result の数");
      assert.equal(typeof calls[0].toolUseId, "string");
      assert.equal(results[0].toolUseId, calls[0].toolUseId);
      for (const e of [calls[0], results[0]]) {
        assert.equal(typeof e.at, "number", `${e.kind} の at`);
        assert.equal(typeof e.sessionId, "string", `${e.kind} の sessionId`);
      }
    }
    if (kind === "jai") assert.ok(t.partials.length >= 1, "partial が hub へ届く");
    await t.sup.stop();
  });
}
