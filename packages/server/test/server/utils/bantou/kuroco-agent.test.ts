import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentPlugin } from "@agent-hand/bantou-agent-bridge/runtime";
import { kurocoAgentPlugin, kurocoCatalog, kurocoEvent, kurocoModelKey, kurocoRunResult, withKurocoAgents } from "../../../../server/utils/bantou/kuroco-agent";

// Kuroco の配置済みエージェントを Server の registry へ重ねる結線（#85）の短い fixture。
// SDK の代わりの物を渡す（singleton の kuroco は触らない。通信・配置・実 plugin の実行はしない）。
type Info = { models: { key: string; value: string }[]; defaultModel: string };
const INFO: Info = { models: [{ key: "sonnet", value: "v-sonnet" }, { key: "opus", value: "v-opus" }], defaultModel: "sonnet" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type FakeModel = { query(input: unknown): AsyncIterable<unknown>; abort(): Promise<void> };
function fakeSdk(agents: Record<string, Info>, make: (key: string, options: Record<string, unknown>) => FakeModel) {
  const calls: { name: string; options: Record<string, unknown> }[] = [];
  const state = { agents, throwOnRead: false };
  const sdk = {
    get agents() { if (state.throwOnRead) throw new Error("台帳が壊れている"); return state.agents; },
    async createAgent(name: string, options: Record<string, unknown>) {
      calls.push({ name, options });
      return Object.fromEntries((state.agents[name]?.models ?? []).map((m) => [m.key, () => make(m.key, options)]));
    },
  };
  return { sdk: sdk as never, calls, state };
}
const okModel = (sessionId = "ks-1"): FakeModel => ({
  query: async function* () { yield { kind: "result", type: "success", sessionId, finalText: "done", structuredOutput: { status: "completed" } }; },
  abort: async () => {},
});
const req = (over: Record<string, unknown> = {}) => ({ mode: "worker", cwd: "/w", profileRef: "default", modelValue: "v-sonnet", input: { text: "hi" }, permissionPolicy: { mode: "default", allowedTools: ["A"], disallowedTools: ["B"] }, ...over }) as never;
const deps = (approval: (...a: unknown[]) => Promise<unknown> = async () => ({ decision: "deny", reason: "worker run: denied" })) => ({ approval }) as never;
async function collect(h: { events: AsyncIterable<{ kind: string }> }): Promise<{ kind: string; result?: Record<string, any> }[]> {
  const out: { kind: string }[] = [];
  for await (const e of h.events) out.push(e);
  return out;
}
const basePlugin = (id: string): AgentPlugin => ({
  manifest: { schemaVersion: 1, id, label: `${id}-base`, transport: "cli", capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true }, catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] } } as never,
  create: () => ({ probe: async () => ({ available: true }), start: () => { throw new Error("base の start は呼ばない"); } }) as never,
});

test("kurocoModelKey: 値に合う key が 1 つの時だけ決まる。未指定・無い・曖昧は断る（既定の model へ替えない）", () => {
  assert.equal(kurocoModelKey("a", INFO as never, "v-opus"), "opus");
  assert.throws(() => kurocoModelKey("a", INFO as never, undefined), /model が指定されていない/);
  assert.throws(() => kurocoModelKey("a", INFO as never, null), /model が指定されていない/);
  assert.throws(() => kurocoModelKey("a", INFO as never, "v-haiku"), /無い model: v-haiku/);
  assert.throws(() => kurocoModelKey("a", { models: [{ key: "x", value: "v" }, { key: "y", value: "v" }], defaultModel: "x" } as never, "v"), /複数在る/);
});

test("kurocoCatalog: model が無い・defaultModel が一覧に無い台帳は null", () => {
  assert.deepEqual(kurocoCatalog(INFO as never)?.models.map((m) => m.id), ["sonnet", "opus"]);
  assert.equal(kurocoCatalog(INFO as never)?.recommendedModelId, "sonnet");
  assert.equal(kurocoCatalog({ models: [], defaultModel: "sonnet" } as never), null);
  assert.equal(kurocoCatalog({ models: [{ key: "opus", value: "v" }], defaultModel: "sonnet" } as never), null);
});

test("kurocoRunResult / kurocoEvent: success・aborted・error と、読めない形（ok と見なさない）", () => {
  assert.deepEqual(kurocoRunResult({ type: "success", finalText: "t", structuredOutput: { a: 1 } }, "s1"), { outcome: "ok", providerSessionId: "s1", finalText: "t", structuredOutput: { a: 1 } });
  assert.equal(kurocoRunResult({ type: "aborted" }, undefined).outcome, "cancelled");
  const e = kurocoRunResult({ type: "error", error: { code: "rate_limited", message: "混んでいる" } }, "s1");
  assert.equal(e.outcome, "error");
  assert.equal(e.error?.code, "provider_error");
  assert.match(e.error?.message ?? "", /混んでいる.*rate_limited/);
  const odd = kurocoRunResult({ type: "weird" }, "s1");
  assert.equal(odd.outcome, "error");
  assert.match(odd.error?.message ?? "", /type=weird/);
  assert.equal(kurocoEvent({ kind: "unknown_kind", sessionId: "s1" } as never), null);
  assert.equal(kurocoEvent({ kind: "result", type: "success", sessionId: "s1" } as never)?.kind, "run_end");
});

test("withKurocoAgents: 配置済みを重ね、同じ id は既存が勝ち、台帳の変化（版の切替・取り外し）は次の呼び出しから見える", () => {
  const logs: string[] = [];
  const f = fakeSdk({ kagent: INFO, claude: INFO }, () => okModel());
  const reg = withKurocoAgents(createRegistry([basePlugin("claude")]), { sdk: f.sdk, log: (m) => logs.push(m) });
  assert.deepEqual(reg.ids(), ["claude", "kagent"]);
  assert.deepEqual(reg.ids(), ["claude", "kagent"]);
  assert.equal(reg.manifest("claude").label, "claude-base", "既存の plugin を Kuroco の物で置き換えない");
  assert.equal(logs.filter((l) => /既存/.test(l)).length, 1, "同じ知らせは 1 回だけ");
  assert.deepEqual(reg.manifest("kagent").catalog?.models.map((m) => m.value), ["v-sonnet", "v-opus"]);
  assert.deepEqual(reg.manifests().map((m) => m.id), ["claude", "kagent"]);
  // 版の切替: 台帳の model が変わる
  f.state.agents = { kagent: { models: [{ key: "sonnet", value: "v-sonnet-2" }], defaultModel: "sonnet" } };
  assert.deepEqual(reg.manifest("kagent").catalog?.models.map((m) => m.value), ["v-sonnet-2"]);
  // 取り外し: 載らなくなる（別の plugin へ替えない）
  f.state.agents = {};
  assert.deepEqual(reg.ids(), ["claude"]);
  assert.throws(() => reg.create("kagent", deps()));
  // 台帳を読めない: 既存だけで続ける
  f.state.throwOnRead = true;
  assert.deepEqual(reg.ids(), ["claude"]);
  assert.equal(logs.filter((l) => /台帳を読めない/.test(l)).length, 1);
});

test("起動（配置済み）: createAgent → model key の factory → query。options は起動の指定のまま、result は run_end になる", async () => {
  const made: string[] = [];
  const f = fakeSdk({ kagent: INFO }, (key) => { made.push(key); return okModel("ks-9"); });
  const reg = withKurocoAgents(createRegistry([basePlugin("claude")]), { sdk: f.sdk, log: () => {} });
  const h = reg.create("kagent", deps()).start(req({ modelValue: "v-opus", resumeRef: "prev-1", outputSchema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] } }), new AbortController().signal);
  const evs = await collect(h as never);
  await h.close();
  assert.deepEqual(made, ["opus"], "指定の model の key だけを作る");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]?.name, "kagent");
  const o = f.calls[0]!.options;
  assert.equal(o.cwd, "/w");
  assert.equal(o.permissionMode, "default");
  assert.deepEqual(o.allowedTools, ["A"]);
  assert.deepEqual(o.disallowedTools, ["B"]);
  assert.equal(o.resume, "prev-1");
  assert.equal(typeof o.canUseTool, "function");
  const end = evs.at(-1)!;
  assert.equal(end.kind, "run_end");
  assert.equal(end.result?.outcome, "ok");
  assert.equal(end.result?.providerSessionId, "ks-9");
  assert.deepEqual(end.result?.structuredOutput, { status: "completed" });
});

test("起動: 空の env・env の無い指定は Options に env を入れず、空でない env はそのまま渡す（黙って落とさない）", async () => {
  const optionsOf = async (over: Record<string, unknown>) => {
    const f = fakeSdk({ kagent: INFO }, () => okModel("ks-env"));
    const h = kurocoAgentPlugin("kagent", INFO as never, f.sdk).create(deps()).start(req(over), new AbortController().signal);
    await collect(h as never);
    await h.close();
    assert.equal(f.calls.length, 1);
    return f.calls[0]!.options;
  };
  assert.equal(Object.hasOwn(await optionsOf({}), "env"), false);
  assert.equal(Object.hasOwn(await optionsOf({ env: {} }), "env"), false);
  assert.deepEqual((await optionsOf({ env: { BT_SYNTHETIC: "1" } })).env, { BT_SYNTHETIC: "1" });
});

test("起動（通知の欠落・未配置・無い model・未指定）: createAgent を呼ばずに error で終わる", async () => {
  const f = fakeSdk({ kagent: INFO }, () => okModel());
  const plugin = kurocoAgentPlugin("kagent", INFO as never, f.sdk);
  const run = async (r: never) => (await collect(plugin.create(deps()).start(r, new AbortController().signal) as never)).at(-1)!;
  const noModel = await run(req({ modelValue: "v-haiku" }));
  assert.equal(noModel.result?.outcome, "error");
  assert.match(noModel.result?.error?.message, /無い model: v-haiku/);
  const unset = await run(req({ modelValue: null }));
  assert.match(unset.result?.error?.message, /model が指定されていない/);
  const interactive = await run(req({ mode: "interactive" }));
  assert.match(interactive.result?.error?.message, /未対応/);
  // manifest を作った後で台帳から消えた（配置の通知が来ていない・取り外された）
  f.state.agents = {};
  const gone = await run(req());
  assert.equal(gone.result?.outcome, "error");
  assert.match(gone.result?.error?.message, /配置されていないエージェント: kagent/);
  assert.equal(f.calls.length, 0, "どの場合も createAgent を呼ばない");
  assert.deepEqual(await plugin.create(deps()).probe({ platform: "x", env: {} }), { available: false, code: "provider_error", reason: "kuroco: 配置されていないエージェント: kagent" });
});

test("障害: createAgent の失敗・query の例外・result の無い終わりは error（ok にしない）", async () => {
  const end = async (sdk: never) => (await collect(kurocoAgentPlugin("kagent", INFO as never, sdk).create(deps()).start(req(), new AbortController().signal) as never)).at(-1)!;
  const boom = { agents: { kagent: INFO }, createAgent: async () => { throw new Error("読み込めない"); } } as never;
  const a = await end(boom);
  assert.equal(a.result?.outcome, "error");
  assert.match(a.result?.error?.message, /読み込めない/);
  // eslint-disable-next-line require-yield
  const b = await end(fakeSdk({ kagent: INFO }, () => ({ query: async function* () { throw new Error("途中で落ちた"); }, abort: async () => {} })).sdk);
  assert.match(b.result?.error?.message, /途中で落ちた/);
  const c = await end(fakeSdk({ kagent: INFO }, () => ({ query: async function* () {}, abort: async () => {} })).sdk);
  assert.equal(c.result?.outcome, "error");
  assert.match(c.result?.error?.message, /result が無いまま/);
  const d = await end(fakeSdk({ kagent: INFO }, () => ({ query: async function* () { yield { kind: "result", type: "error", sessionId: "s", error: { code: "x1", message: "だめ" } }; }, abort: async () => {} })).sdk);
  assert.equal(d.result?.error?.code, "provider_error");
  assert.match(d.result?.error?.message, /だめ.*x1/);
});

test("abort: interrupt は Model.abort を呼び、aborted の result が cancelled になる。起動の前の中止は query を始めない", async () => {
  let aborts = 0;
  let queries = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const f = fakeSdk({ kagent: INFO }, () => ({
    query: async function* () { queries++; await gate; yield { kind: "result", type: "aborted", sessionId: "ks-a" }; },
    abort: async () => { aborts++; release(); },
  }));
  const plugin = kurocoAgentPlugin("kagent", INFO as never, f.sdk);
  const h = plugin.create(deps()).start(req(), new AbortController().signal);
  const done = collect(h as never);
  for (let i = 0; i < 100 && queries === 0; i++) await sleep(5);
  assert.equal(queries, 1);
  await h.interrupt();
  const evs = await done;
  await h.close();
  assert.ok(aborts >= 1, "Model.abort を呼ぶ");
  assert.equal(evs.at(-1)?.result?.outcome, "cancelled");
  // signal での中止（worker.ts の agentAbort）も同じ口を通る
  const ac = new AbortController();
  ac.abort();
  const before = queries;
  const evs2 = await collect(plugin.create(deps()).start(req(), ac.signal) as never);
  assert.equal(evs2.at(-1)?.result?.outcome, "cancelled");
  assert.equal(queries, before, "起動の前に止めたら query を始めない");
});

test("許可: 道具の許可は host の approval が決め、拒否・例外は deny で agent へ戻る（許可へ倒さない）", async () => {
  const got: unknown[] = [];
  const run = async (approval: (...a: unknown[]) => Promise<unknown>) => {
    let answer: unknown;
    const f = fakeSdk({ kagent: INFO }, (_k, options) => ({
      query: async function* () {
        answer = await (options.canUseTool as (...a: unknown[]) => Promise<unknown>)("Bash", { command: "ls" }, { toolUseId: "t1" });
        yield { kind: "result", type: "success", sessionId: "s", structuredOutput: {} };
      },
      abort: async () => {},
    }));
    await collect(kurocoAgentPlugin("kagent", INFO as never, f.sdk).create(deps(approval)).start(req(), new AbortController().signal) as never);
    return answer as { behavior: string; message?: string };
  };
  const denied = await run(async (...a) => { got.push(a); return { decision: "deny", reason: "worker run: denied" }; });
  assert.equal(denied.behavior, "deny");
  assert.match(denied.message ?? "", /worker run: denied/);
  assert.equal(got.length, 1, "host の approval へ聞く");
  assert.equal((got[0] as { askId?: string }[])[0]?.askId, "t1", "Kuroco の toolUseId が askId になる");
  assert.equal((await run(async () => ({ decision: "allow" }))).behavior, "allow");
  const thrown = await run(async () => { throw new Error("聞けない"); });
  assert.equal(thrown.behavior, "deny");
  assert.match(thrown.message ?? "", /聞けない/);
  assert.equal((await run(async () => ({ decision: "later" }))).behavior, "deny");
});
