/**
 * ask-broker（src/conversation/ask-broker.ts、計画の単位 B7）の test。supervisor に繋ぎ、偽の claude だけを起こす。
 * 一時の dir（lock）は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor } from "../src/conversation/conversation-supervisor.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import type { ConversationEvent } from "../src/conversation/types.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-ask-broker-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-ask.mjs", import.meta.url));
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

const A = { kind: "web", id: "c-a" };
const B = { kind: "desktop", id: "c-b" };

let n = 0;
async function setup(withBroker = true) {
  const base = join(ROOT, `g${++n}`);
  const gotFile = join(base, "got.jsonl");
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const sup = createConversationSupervisor({
    session: "sess",
    guard,
    hub,
    budget,
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_GOT_FILE: gotFile },
    maxRestarts: 0,
    ...(withBroker ? { askBroker: broker } : {}),
  });
  sups.push(sup);
  assert.deepEqual(await sup.start(), { ok: true });
  const events = (): ConversationEvent[] => hub.page("sess", { latest: true }, 500).events;
  /** 偽の claude が受けた control_response（fake が FAKE_GOT_FILE に書いた物を読む） */
  const got = (): { request_id: string; subtype: string; response?: Record<string, unknown>; error?: string }[] =>
    existsSync(gotFile) ? readFileSync(gotFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const ask = async (id: string, tool: string) => {
    assert.equal(await sup.send(`ask ${id} ${tool}`), true);
    if (withBroker) await until(() => broker.pending().some((p) => p.askId === id));
  };
  return { sup, hub, broker, events, got, ask };
}

const resolvedOf = (evs: ConversationEvent[], askId: string) => evs.filter((e) => e.kind === "ask_resolved" && e.askId === askId);

test("同時の 2 返事: control_response は 1 つだけ、もう一方は already_resolved。ask と ask_resolved が hub に入る", async () => {
  const t = await setup();
  await t.ask("r1", "Bash");
  const ask = t.events().find((e) => e.kind === "ask");
  assert.ok(ask && ask.kind === "ask" && ask.type === "permission" && ask.toolName === "Bash" && ask.sessionId === "s1");
  const [x, y] = await Promise.all([Promise.resolve(t.broker.answer("r1", { decision: "allow" }, A)), Promise.resolve(t.broker.answer("r1", { decision: "deny" }, B))]);
  assert.deepEqual(x, { ok: true, decision: "allow" });
  assert.deepEqual(y, { ok: false, reason: "already_resolved", by: A, decision: "allow" });
  await until(() => t.got().length === 1);
  await new Promise((r) => setTimeout(r, 100));
  const g = t.got().filter((r) => r.request_id === "r1");
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].response, { behavior: "allow", updatedInput: { command: "ls" } });
  const res = resolvedOf(t.events(), "r1");
  assert.equal(res.length, 1);
  assert.deepEqual({ d: res[0].kind === "ask_resolved" && res[0].decision, by: res[0].kind === "ask_resolved" && res[0].by }, { d: "allow", by: A });
  assert.deepEqual(t.broker.pending(), []);
  assert.deepEqual(t.broker.answer("nope", { decision: "allow" }, A), { ok: false, reason: "unknown" });
  await t.sup.stop();
});

test("permission: deny は message 付き、今後も許可は permission_suggestions を updatedPermissions に", async () => {
  const t = await setup();
  await t.ask("d1", "Bash");
  assert.deepEqual(t.broker.answer("d1", { decision: "deny", message: "no" }, A), { ok: true, decision: "deny" });
  await t.ask("m1", "Bash");
  assert.deepEqual(t.broker.answer("m1", { decision: "allow", remember: true }, B), { ok: true, decision: "allow" });
  await until(() => t.got().length === 2);
  const byId = Object.fromEntries(t.got().map((r) => [r.request_id, r.response]));
  assert.deepEqual(byId.d1, { behavior: "deny", message: "no" });
  assert.deepEqual(byId.m1, {
    behavior: "allow",
    updatedInput: { command: "ls" },
    updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "localSettings" }],
  });
  await t.sup.stop();
});

test("AskUserQuestion は updatedInput.answers、ExitPlanMode の承認は allow、差し戻しは deny", async () => {
  const t = await setup();
  await t.ask("q1", "AskUserQuestion");
  assert.equal(t.events().find((e) => e.kind === "ask" && e.askId === "q1")?.kind === "ask" && (t.events().find((e) => e.kind === "ask" && e.askId === "q1") as { type: string }).type, "question");
  assert.equal(t.broker.answer("q1", { decision: "allow" }, A).ok, false, "question に allow は invalid");
  assert.equal(t.broker.answer("q1", { decision: "allow", remember: true }, A).ok, false);
  assert.deepEqual(t.broker.answer("q1", { decision: "answer", answers: { Q1: "b" } }, A), { ok: true, decision: "answered" });
  await t.ask("p1", "ExitPlanMode");
  assert.equal(t.broker.answer("p1", { decision: "answer", answers: {} }, A).ok, false, "plan に answer は invalid");
  assert.equal(t.broker.answer("p1", { decision: "allow", remember: true }, A).ok, false, "plan に今後も許可は無い");
  assert.deepEqual(t.broker.answer("p1", { decision: "allow" }, A), { ok: true, decision: "allow" });
  await t.ask("p2", "ExitPlanMode");
  assert.deepEqual(t.broker.answer("p2", { decision: "deny", message: "直して" }, B), { ok: true, decision: "deny" });
  await until(() => t.got().length === 3);
  const byId = Object.fromEntries(t.got().map((r) => [r.request_id, r.response]));
  assert.deepEqual(byId.q1, { behavior: "allow", updatedInput: { questions: [{ question: "Q1", options: [{ label: "a" }, { label: "b" }] }], answers: { Q1: "b" } } });
  assert.deepEqual(byId.p1, { behavior: "allow", updatedInput: { plan: "p" } });
  assert.deepEqual(byId.p2, { behavior: "deny", message: "直して" });
  assert.equal((resolvedOf(t.events(), "q1")[0] as { decision: string }).decision, "answered");
  await t.sup.stop();
});

test("claude の cancel で cancelled（返事は書かない）、後の返事は already_resolved", async () => {
  const t = await setup();
  await t.ask("c1", "Bash");
  t.sup.send("cancel c1");
  await until(() => resolvedOf(t.events(), "c1").length === 1);
  const r = resolvedOf(t.events(), "c1")[0] as { decision: string; by: { kind: string } };
  assert.equal(r.decision, "cancelled");
  assert.equal(r.by.kind, "claude");
  assert.deepEqual(t.broker.pending(), []);
  assert.deepEqual(t.broker.answer("c1", { decision: "allow" }, A), { ok: false, reason: "already_resolved", by: { kind: "claude" }, decision: "cancelled" });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.got().length, 0);
  await t.sup.stop();
});

test("process の終了・session の停止で待ちが全部 cancelled で解ける", async () => {
  const t = await setup();
  await t.ask("e1", "Bash");
  await t.ask("e2", "ExitPlanMode");
  assert.deepEqual(t.broker.pending().map((p) => p.askId).sort(), ["e1", "e2"]);
  t.sup.send("exit");
  await until(() => t.sup.state === "failed");
  assert.deepEqual(t.broker.pending(), []);
  for (const id of ["e1", "e2"]) assert.equal((resolvedOf(t.events(), id)[0] as { decision: string }).decision, "cancelled");

  const u = await setup();
  await u.ask("s1", "Bash");
  await u.sup.stop();
  assert.deepEqual(u.broker.pending(), []);
  assert.equal((resolvedOf(u.events(), "s1")[0] as { decision: string }).decision, "cancelled");
});

test("onCanUseTool も askBroker も無い時は deny を返す", async () => {
  const t = await setup(false);
  await t.ask("n1", "Bash");
  await until(() => t.got().length === 1);
  assert.deepEqual(t.got()[0], { subtype: "success", request_id: "n1", response: { behavior: "deny", message: "no permission handler" } });
  await t.sup.stop();
});

test("R36 low6 複数選択: 問いの文 → label の配列は claude 向けに \", \" で繋ぐ（古い形の文字も受ける）", async () => {
  const t = await setup();
  await t.ask("q1", "AskUserQuestion");
  assert.deepEqual(t.broker.answer("q1", { decision: "answer", answers: { Q1: ["a", "b"], Q2: ["x"], Q3: "old" } }, A), { ok: true, decision: "answered" });
  await until(() => t.got().length === 1);
  const r = t.got()[0]!.response as { updatedInput: { answers: unknown } };
  assert.deepEqual(r.updatedInput.answers, { Q1: "a, b", Q2: "x", Q3: "old" });
  assert.equal(JSON.stringify(r).includes("bantou"), false, "配列の添えは JSON に出ない");
  await t.sup.stop();
});
