/**
 * C2: answerAsk・pendingAsks・setPermissionMode・setSessionModel（会話の表示の stream の道）を schema ごと結合で確かめる。
 * 偽の claude（fixtures/fake-claude-supervisor.mjs）と supervisor・hub・AskBroker を sessions.conversationOf の形で渡す。本物の claude は起こさない。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { toAskReply } from "../src/graphql/resolvers/conversation.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-gql-c2-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const CONTROL_OUT = join(ROOT, "control.jsonl");
const stops: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of stops) await s();
  rmSync(ROOT, { recursive: true, force: true });
});

const schema = buildSchema();
const budget = createBufferBudget({ epoch: "ep1" });
const hub = createConversationHub({ budget });
const askBroker = createAskBroker({ session: "sess", hub });
const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(ROOT, s)) });
const sup = createConversationSupervisor({ session: "sess", guard, hub, budget, askBroker, claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env, FAKE_CONTROL_OUT: CONTROL_OUT } });
stops.push(() => sup.stop());
const modelCalls: unknown[][] = [];
const sessions = {
  conversationOf: (name: string) => (name === "sess" ? { supervisor: sup, hub, budget, askBroker } : undefined),
  setModel: async (name: string, model: string | null, o: unknown) => {
    modelCalls.push([name, model, o]);
    return { name, model, modelRestarted: null, modelRestartReason: null };
  },
};
const ctxOf = (kind: string, id: string) => ({ services: { sessions }, launcher: false, client: { kind, id } }) as unknown as GraphqlContext;
const run = async (src: string, variableValues: Record<string, unknown> = {}, ctx = ctxOf("desktop", "d1")) =>
  (await execute({ schema, document: parse(src), contextValue: ctx, variableValues })) as ExecutionResult<Record<string, any>>;

const ANSWER = `mutation($s: String!, $a: String!, $r: AskReplyInput!) { answerAsk(session: $s, askId: $a, reply: $r) { result decision by message } }`;
const controls = (): { subtype: string; [k: string]: unknown }[] =>
  existsSync(CONTROL_OUT) ? readFileSync(CONTROL_OUT, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("pendingAsks に待ちが出て、2 client の同時の answerAsk は 1 つ ok・1 つ already_resolved（誰が・何を）", async () => {
  const gate = askBroker.requestGate({ askId: "g1", toolName: "center:trust_folder", input: { path: "/x" } });
  const pend = await run(`query($s: String!) { pendingAsks(session: $s) { askId data } }`, { s: "sess" });
  assert.equal(pend.errors, undefined);
  assert.deepEqual(pend.data!.pendingAsks.map((a: any) => a.askId), ["g1"]);
  assert.equal(pend.data!.pendingAsks[0].data.toolName, "center:trust_folder");
  const [a, b] = await Promise.all([
    run(ANSWER, { s: "sess", a: "g1", r: { decision: "allow" } }, ctxOf("desktop", "d1")),
    run(ANSWER, { s: "sess", a: "g1", r: { decision: "deny", message: "no" } }, ctxOf("web", "w1")),
  ]);
  assert.equal(a.errors, undefined);
  assert.equal(b.errors, undefined);
  const results = [a.data!.answerAsk, b.data!.answerAsk];
  const ok = results.filter((r) => r.result === "ok");
  const late = results.filter((r) => r.result === "already_resolved");
  assert.equal(ok.length, 1);
  assert.equal(late.length, 1);
  assert.deepEqual(late[0].by, { kind: "desktop", id: "d1" });
  assert.equal(late[0].decision, "allow");
  assert.equal(await gate, "allow");
  const empty = await run(`query($s: String!) { pendingAsks(session: $s) { askId } }`, { s: "sess" });
  assert.deepEqual(empty.data!.pendingAsks, []);
});

test("answerAsk: 知らない askId は unknown、形の違う reply は invalid、会話でない session は not_conversation", async () => {
  assert.equal((await run(ANSWER, { s: "sess", a: "nope", r: { decision: "allow" } })).data!.answerAsk.result, "unknown");
  assert.equal((await run(ANSWER, { s: "sess", a: "nope", r: { decision: "maybe" } })).data!.answerAsk.result, "invalid");
  const r = await run(ANSWER, { s: "tui", a: "x", r: { decision: "allow" } });
  assert.equal(r.errors?.[0].extensions?.reason, "not_conversation");
});

test("会話の session: setSessionModel は記録を更新して set_model を送り、setPermissionMode は set_permission_mode を送る", async () => {
  assert.deepEqual(await sup.start(), { ok: true });
  const m = await run(`mutation { setSessionModel(name: "sess", model: "opus-x", restart: true) { name model modelRestarted } }`);
  assert.equal(m.errors, undefined);
  assert.deepEqual(modelCalls.at(-1), ["sess", "opus-x", { restart: false, interrupt: false }]);
  assert.equal(m.data!.setSessionModel.modelRestarted, null);
  await until(() => controls().some((c) => c.subtype === "set_model"));
  assert.equal(controls().find((c) => c.subtype === "set_model")!.model, "opus-x");
  const p = await run(`mutation { setPermissionMode(session: "sess", mode: "plan") }`);
  assert.equal(p.errors, undefined);
  assert.equal(p.data!.setPermissionMode, true);
  assert.equal(controls().find((c) => c.subtype === "set_permission_mode")!.mode, "plan");
});

test("会話の session の claude が動いていない（not_sent・exited）: setSessionModel は失敗にせず保存した結果と modelRestarted: false・理由を返す。error・timeout は失敗のまま", async () => {
  const saved: unknown[][] = [];
  const withSetModel = (r: { ok: false; kind: string; subtype: string }) => {
    const stub = { setModel: async () => r };
    const ss = {
      conversationOf: () => ({ supervisor: stub, hub, budget, askBroker }),
      setModel: async (name: string, model: string | null, o: unknown) => {
        saved.push([name, model, o]);
        return { name, model, modelRestarted: null, modelRestartReason: null };
      },
    };
    return ({ services: { sessions: ss }, launcher: false, client: { kind: "desktop", id: "d1" } }) as unknown as GraphqlContext;
  };
  const Q = `mutation { setSessionModel(name: "sess", model: "opus-z", restart: true) { name model modelRestarted modelRestartReason } }`;
  for (const kind of ["not_sent", "exited"]) {
    const m = await run(Q, {}, withSetModel({ ok: false, kind, subtype: "set_model" }));
    assert.equal(m.errors, undefined, kind);
    assert.equal(m.data!.setSessionModel.model, "opus-z");
    assert.equal(m.data!.setSessionModel.modelRestarted, false);
    assert.match(m.data!.setSessionModel.modelRestartReason, /動いていない/);
  }
  assert.deepEqual(saved.at(-1), ["sess", "opus-z", { restart: false, interrupt: false }]);
  for (const kind of ["error", "timeout"]) {
    const m = await run(Q, {}, withSetModel({ ok: false, kind, subtype: "set_model" }));
    assert.equal(m.errors?.[0].extensions?.code, "OPERATION_FAILED", kind);
    assert.equal(m.errors?.[0].extensions?.reason, kind);
  }
});

test("会話でない session: setSessionModel は今の道（sessions.setModel の restart のまま）、setPermissionMode は not_conversation", async () => {
  const before = controls().length;
  const m = await run(`mutation { setSessionModel(name: "tui", model: "sonnet-y", restart: true) { name model } }`);
  assert.equal(m.errors, undefined);
  assert.deepEqual(modelCalls.at(-1), ["tui", "sonnet-y", { restart: true, interrupt: false }]);
  assert.equal(controls().length, before);
  const p = await run(`mutation { setPermissionMode(session: "tui", mode: "plan") }`);
  assert.equal(p.errors?.[0].extensions?.reason, "not_conversation");
});

test("R36 low6 toAskReply: answers は 問いの文 → label の配列（古い形の文字は要素 1 つに）。他の形は null", () => {
  assert.deepEqual(toAskReply({ decision: "answer", answers: { "言語は?": ["Go"], "対象は?": ["web", "desktop"] } }), {
    decision: "answer",
    answers: { "言語は?": ["Go"], "対象は?": ["web", "desktop"] },
  });
  assert.deepEqual(toAskReply({ decision: "answer", answers: { "言語は?": "Go" } }), { decision: "answer", answers: { "言語は?": ["Go"] } });
  assert.equal(toAskReply({ decision: "answer", answers: { "言語は?": [1] } }), null);
  assert.equal(toAskReply({ decision: "answer", answers: { "言語は?": { a: 1 } } }), null);
});
