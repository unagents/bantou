/**
 * 切り替え後も、interrupt・setModel・setPermissionMode の返り値が今（切り替え前の ControlResult）と同じである事を、
 * GraphQL の resolver まで通して見る。plugin の契約の error の code ごとに表にして全部見る（docs/design/agent-plugins.md「Center のつなぎ」）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execute, parse, type ExecutionResult } from "graphql";
import { AgentRuntimeError, createRegistry, type AgentInstance } from "@agent-hand/bantou-agent-bridge/runtime";
import { dummyManifest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { createAgentConversation } from "../src/conversation/agent-conversation.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { fakePlugin } from "./helpers/fake-agent-plugin.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-ctl-map-"));
const convs: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of convs) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});
const schema = buildSchema();
type Code = AgentRuntimeError["code"] | "ok";
let n = 0;

/** 指定の code を interrupt・setModel・setPermissionMode が投げる会話を作り、resolver 経由で呼ぶ */
async function setup(code: Code) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const f = fakePlugin();
  const reg = createRegistry([{ manifest: dummyManifest("fake", "cli"), create: (deps) => {
    const inst = f.agent(deps.approval);
    const fail = async () => { if (code !== "ok") throw new AgentRuntimeError(code, `x:${code}`); };
    return { ...inst, start: (req, sig) => { const h = inst.start(req, sig); return new Proxy(h, { get: (t, k) => (k === "interrupt" || k === "setModel" || k === "setPermissionMode" ? fail : Reflect.get(t, k)) }); } } as AgentInstance;
  } }]);
  const sup = createAgentConversation({
    session: "sess", guard, hub, budget, agent: (approval) => reg.create("fake", { ...testDeps(), approval }),
    request: { cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" } },
  });
  convs.push(sup);
  assert.deepEqual(await sup.start(), { ok: true });
  const sessions = {
    conversationOf: (name: string) => (name === "sess" ? { supervisor: sup, hub, budget } : undefined),
    setModel: async (name: string, model: string | null) => ({ name, model, modelRestarted: null, modelRestartReason: null }),
  };
  const ctx = { services: { sessions }, launcher: false, client: { kind: "desktop", id: "d1" } } as unknown as GraphqlContext;
  const run = async (src: string) => (await execute({ schema, document: parse(src), contextValue: ctx })) as ExecutionResult<Record<string, any>>;
  return {
    interrupt: async () => (await run(`mutation { interrupt(session: "sess") }`)),
    model: async () => (await run(`mutation { setSessionModel(name: "sess", model: "m2") { modelRestarted modelRestartReason } }`)),
    mode: async () => (await run(`mutation { setPermissionMode(session: "sess", mode: "plan") }`)),
  };
}
const reasonOf = (r: ExecutionResult<any>) => (r.errors?.[0]?.extensions as { reason?: string } | undefined)?.reason;

// 操作 × code → 今（切り替え前）の返り値。Claude の plugin は not_sent/exited/cancelled → run_closed、止める turn が無い interrupt → not_running。Codex は not_sent → not_running、終わった → run_closed
test("interrupt: not_running は今と同じ ok（busy でない時）、run_closed は false", async () => {
  assert.equal((await (await setup("ok")).interrupt()).data!.interrupt, true);
  const a = await (await setup("not_running")).interrupt();
  assert.equal(a.errors, undefined);
  assert.equal(a.data!.interrupt, true);
  assert.equal((await (await setup("run_closed")).interrupt()).data!.interrupt, false);
  assert.equal((await (await setup("plugin_error")).interrupt()).data!.interrupt, false);
  assert.equal((await (await setup("unsupported_operation")).interrupt()).data!.interrupt, false);
});

test("setSessionModel: not_running・run_closed は記録保存済みで「次の起動から効く」（失敗にしない）", async () => {
  for (const code of ["not_running", "run_closed"] as const) {
    const r = await (await setup(code)).model();
    assert.equal(r.errors, undefined, code);
    assert.equal(r.data!.setSessionModel.modelRestarted, false, code);
    assert.match(r.data!.setSessionModel.modelRestartReason, /次の起動/, code);
  }
  const ok = await (await setup("ok")).model();
  assert.equal(ok.data!.setSessionModel.modelRestarted, null);
  const e = await (await setup("plugin_error")).model();
  assert.equal(reasonOf(e), "error");
  const u = await (await setup("unsupported_operation")).model();
  assert.equal(reasonOf(u), "unsupported");
});

test("setPermissionMode: not_running は not_sent、run_closed は exited の失敗（OPERATION_FAILED）。invalid_request・plugin_error は error", async () => {
  assert.equal((await (await setup("ok")).mode()).data!.setPermissionMode, true);
  assert.equal(reasonOf(await (await setup("not_running")).mode()), "not_sent");
  assert.equal(reasonOf(await (await setup("run_closed")).mode()), "exited");
  assert.equal(reasonOf(await (await setup("invalid_request")).mode()), "error");
  assert.equal(reasonOf(await (await setup("plugin_error")).mode()), "error");
  assert.equal(reasonOf(await (await setup("unsupported_operation")).mode()), "unsupported");
});
