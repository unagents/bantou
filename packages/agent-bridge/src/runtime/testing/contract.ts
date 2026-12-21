/** 契約 test。claude・codex・jai の plugin も `runContractSuite(() => plugin)` でそのまま通す。test 用の入口。 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentDeps, AgentPlugin, ApprovalDecision, RunMode, RunRequest } from "../contract.ts";
import type { RunEnd, RunUsage, RuntimeEvent } from "../events.ts";
import { AgentRuntimeError } from "../errors.ts";
import { createRegistry } from "../registry.ts";
import { testDeps } from "./dummies.ts";

export function baseRequest(plugin: AgentPlugin, over: Partial<RunRequest> = {}): RunRequest {
  return {
    mode: "worker", cwd: "/tmp", profileRef: "p", modelValue: plugin.manifest.catalog?.models[0]?.value ?? "model", env: {},
    permissionPolicy: { mode: "default" }, input: { text: over.mode === "interactive" ? "" : "hi" }, ...over,
  };
}

async function collect(it: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const out: RuntimeEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

/** 答えが相手（provider）に届いたかを見る口。run ごとに作る。 */
export type AnswerProbe = {
  /** RunRequest.env に足す物（偽の app-server の記録 file など） */
  env: Record<string, string>;
  /** 相手に届いた答えを返す（届くまで待つ）。events は run の event の iterator（ダミーは notice で知らせる） */
  reached(events: AsyncIterator<RuntimeEvent>): Promise<unknown>;
};

/**
 * plugin ごとに渡す物。無い時はダミーの書き方（発言 `ask:...`、答えは notice(approval) の JSON）。
 * host の側（deps.approval）に届いた問いの中身は、全 plugin 共通で見る。
 */
export type ContractOptions = {
  /** 問いを起こす発言。hang = 答えが来るまで待つ問い */
  askText?(kind: "permission" | "question" | "hang"): string;
  answerProbe?(): AnswerProbe;
  /** 相手に届くはずの形（既定は答えそのまま） */
  expectReached?(decision: ApprovalDecision, kind: "permission" | "question"): unknown;
  /** 問いに suggestions が付くか（既定 true） */
  suggestions?: boolean;
  /**
   * 質問（kind: "question"）の問いを出す plugin か（既定 true）。false の plugin では、許可の問いに answer が返った時を代わりに見る
   * （許可と取り違えず、相手に拒否が届く事。expectReached の kind は "permission"）。
   */
  questions?: boolean;
  /**
   * 起動の前に、manifest の catalog で modelValue を確かめ直す plugin か（既定 false = 確かめずにそのまま渡す）。
   * true の plugin（JAI。#7 / #40 の起動入力の再検証）では、catalog に無い値を実行子を起こす前に型付きの invalid_request で断り、null（指定なし）は通す事を見る。
   */
  validatesModel?: boolean;
};

const dummyAnswerProbe = (): AnswerProbe => ({
  env: {},
  async reached(events) {
    for (let i = 0; i < 60; i++) {
      const r = await events.next();
      if (r.done) break;
      if (r.value.kind === "notice" && r.value.code === "approval") return JSON.parse(r.value.text);
    }
    return undefined;
  },
});

export function runContractSuite(name: string, make: () => AgentPlugin, opts: ContractOptions = {}): void {
  const askText = opts.askText ?? ((k) => (k === "question" ? "ask:question:q" : k === "hang" ? "ask:rm" : "ask:perm"));
  const answerProbe = opts.answerProbe ?? dummyAnswerProbe;
  const expectReached = opts.expectReached ?? ((d) => d);
  describe(`contract: ${name}`, () => {
    const inst = () => { const p = make(); return { p, a: createRegistry([p]).create(p.manifest.id, testDeps()) }; };

    it("send: accepted comes first; events caused by it come after the receipt; started (if any) settles", async () => {
      const { p, a } = inst();
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      const order: string[] = [];
      const reader = (async () => { for await (const e of h.events) { if (e.kind === "assistant_block" || (e.kind === "notice" && e.code === "turn_start_failed")) { order.push("event"); break; } } })();
      const r = await h.send({ text: "one" });
      order.push("receipt");
      assert.equal(r.accepted, true);
      await reader;
      assert.deepEqual(order, ["receipt", "event"]);
      if (r.accepted && r.started) {
        const st = await Promise.race([r.started, new Promise<"hang">((res) => setTimeout(() => res("hang"), 2000))]);
        assert.notEqual(st, "hang", "started always settles");
      }
      await h.close();
      if (r.accepted && r.started) assert.ok(await Promise.race([r.started, new Promise((res) => setTimeout(() => res(null), 2000))]), "started settles after close");
    });

    it("probe returns a result", async () => {
      const { a } = inst();
      const r = await a.probe({ platform: "linux", env: {} });
      assert.equal(typeof r.available, "boolean");
    });

    it("worker run: exactly one terminal, last, order kept", async () => {
      const { p, a } = inst();
      const h = a.start(baseRequest(p), new AbortController().signal);
      const evs = await collect(h.events);
      const ends = evs.filter((e): e is RunEnd => e.kind === "run_end");
      assert.equal(ends.length, 1);
      assert.equal(evs.at(-1)?.kind, "run_end");
      assert.equal(ends[0].result.outcome, "ok");
      assert.equal(typeof ends[0].result.durationMs, "number");
      assert.deepEqual(evs.slice(0, -1).map((e) => e.kind), ["assistant_block", "turn_end"]);
      await h.close();
      await h.close();
    });

    it("interactive run: send keeps order; close ends with cancelled once; close is idempotent", async () => {
      const { p, a } = inst();
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      const r1 = await h.send({ text: "one" });
      assert.equal(r1.accepted, true);
      assert.equal(r1.accepted && r1.queued, false, "the first send is not queued");
      await h.send({ text: "two" });
      const it = h.events[Symbol.asyncIterator]();
      const texts: string[] = [];
      while (texts.length < 2) {
        const r = await it.next();
        if (r.value.kind === "assistant_block") texts.push(r.value.text);
      }
      assert.deepEqual(texts, ["echo:one", "echo:two"]);
      await Promise.all([h.close(), h.close()]);
      await h.close();
      const rest: RuntimeEvent[] = [];
      for (let r = await it.next(); !r.done; r = await it.next()) rest.push(r.value);
      assert.equal(rest.filter((e) => e.kind === "run_end").length, 1);
      assert.equal(rest.at(-1)?.kind, "run_end");
      assert.equal((rest.at(-1) as RunEnd).result.outcome, "cancelled");
    });

    it("interactive start takes no input (non-empty is invalid_request), and announces ready with a first status idle", async () => {
      const { p, a } = inst();
      assert.throws(() => a.start(baseRequest(p, { mode: "interactive", input: { text: "hi" } }), new AbortController().signal), (e) => e instanceof AgentRuntimeError && e.code === "invalid_request");
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      const it = h.events[Symbol.asyncIterator]();
      let first: RuntimeEvent | undefined;
      for (let i = 0; i < 10 && !first; i++) { const r = await it.next(); if (r.done) break; if (r.value.kind === "status") first = r.value; }
      assert.deepEqual(first, { kind: "status", state: "idle" });
      await h.close();
    });

    it("interrupt with no running turn is a typed not_running error", async () => {
      const { p, a } = inst();
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      await assert.rejects(() => h.interrupt(), (e) => e instanceof AgentRuntimeError && e.code === "not_running");
      await h.close();
    });

    it("abort signal ends the run as cancelled", async () => {
      const { p, a } = inst();
      const ac = new AbortController();
      const h = a.start(baseRequest(p, { mode: "interactive" }), ac.signal);
      ac.abort();
      const evs = await collect(h.events);
      assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
      assert.equal((evs.at(-1) as RunEnd).result.outcome, "cancelled");
    });

    it(opts.validatesModel ? "rejects a modelValue not in the catalog with invalid_request before starting; null passes" : "passes modelValue through without checking the catalog (unknown value and null)", async () => {
      const { p, a } = inst();
      if (opts.validatesModel) assert.throws(() => a.start(baseRequest(p, { modelValue: "not-in-catalog" }), new AbortController().signal), (e) => e instanceof AgentRuntimeError && e.code === "invalid_request");
      for (const modelValue of opts.validatesModel ? [null] : ["not-in-catalog", null]) {
        const h = a.start(baseRequest(p, { modelValue }), new AbortController().signal);
        const evs = await collect(h.events);
        assert.equal((evs.at(-1) as RunEnd).result.outcome, "ok");
      }
    });

    it("resolveExecutable is optional and passed through to the plugin", () => {
      const p = make();
      let captured: AgentDeps | undefined;
      const spy: AgentPlugin = { manifest: p.manifest, create: (deps) => { captured = deps; return p.create(deps); } };
      createRegistry([spy]).create(spy.manifest.id, testDeps());
      assert.equal(captured!.resolveExecutable, undefined);
      const deps = testDeps();
      deps.resolveExecutable = async (n) => `/x/${n}`;
      createRegistry([spy]).create(spy.manifest.id, deps);
      assert.equal(typeof captured!.resolveExecutable, "function");
    });

    it("interactive run announces the provider session id as an event (not a hub/UI kind)", async () => {
      const { p, a } = inst();
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      const it = h.events[Symbol.asyncIterator]();
      let ps: Extract<RuntimeEvent, { kind: "provider_session" }> | undefined;
      for (let i = 0; i < 10 && !ps; i++) { const r = await it.next(); if (r.done) break; if (r.value.kind === "provider_session") ps = r.value; }
      assert.ok(ps, "provider_session event");
      assert.equal(typeof ps.id, "string");
      assert.ok(ps.prev === null || typeof ps.prev === "string");
      await h.close();
    });

    it("setPermissionMode follows capabilities: supported works, unsupported is unsupported_operation", async () => {
      const { p, a } = inst();
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      assert.ok(["now", "next_turn", false].includes(h.capabilities.setPermissionMode));
      if (h.capabilities.setPermissionMode) await h.setPermissionMode("acceptEdits");
      else await assert.rejects(() => h.setPermissionMode("acceptEdits"), (e) => e instanceof AgentRuntimeError && e.code === "unsupported_operation");
      if (!h.capabilities.setModel) await assert.rejects(() => h.setModel("m1"), (e) => e instanceof AgentRuntimeError && e.code === "unsupported_operation");
      await h.close();
      await assert.rejects(() => h.setPermissionMode("plan"), (e) => e instanceof AgentRuntimeError && (e.code === "run_closed" || e.code === "unsupported_operation"));
    });

    it("attachments reach the plugin with path and image flag", async () => {
      const { p, a } = inst();
      const att = [{ ref: { id: "a1", name: "x.png", mimeType: "image/png" }, path: "/tmp/x.png", image: true }, { ref: { id: "a2" }, path: "/tmp/y.txt", image: false }];
      const h = a.start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      assert.equal((await h.send({ text: "see", attachments: att })).accepted, true);
      const it = h.events[Symbol.asyncIterator]();
      let seen = false;
      for (let i = 0; i < 10 && !seen; i++) { const r = await it.next(); if (r.done) break; if (r.value.kind === "assistant_block") seen = true; }
      assert.ok(seen, "the turn ran with attachments");
      await h.close();
    });

    const decisions: Array<[string, "permission" | "question", ApprovalDecision]> = [
      ["allow with remember and updatedInput", "permission", { decision: "allow", remember: true, updatedInput: { cmd: "ls" } }],
      ["deny with reason", "permission", { decision: "deny", reason: "no" }],
      opts.questions === false
        ? ["an answer to a permission ask", "permission", { decision: "answer", answers: { "Which?": ["A", "B"] } }]
        : ["answer to a question", "question", { decision: "answer", answers: { "Which?": ["A", "B"], "Other": "C" } }],
    ];
    for (const [label, kind, decision] of decisions) {
      it(`approval decision (${label}) and kind/suggestions reach the host; the answer reaches the other side`, async () => {
        const p = make();
        const deps = testDeps();
        let req: { kind?: string; suggestions?: unknown; askId?: string; toolName?: string; mode?: string } | undefined;
        deps.approval = async (r) => { req = r; return decision; };
        const a = createRegistry([p]).create(p.manifest.id, deps);
        const probe = answerProbe();
        const h = a.start(baseRequest(p, { mode: "interactive", env: probe.env }), new AbortController().signal);
        await h.send({ text: askText(kind) });
        const it = h.events[Symbol.asyncIterator]();
        const got = await probe.reached(it);
        assert.ok(req, "the question reached the host");
        assert.equal(req.kind ?? "permission", kind);
        assert.equal(typeof req.askId, "string");
        assert.ok(req.askId);
        assert.equal(req.mode, "interactive");
        if (opts.suggestions !== false) assert.ok(req.suggestions !== undefined);
        assert.deepEqual(got, expectReached(decision, kind));
        await h.close();
      });
    }

    it("an answer decision is denied for a worker run (the question never reaches the host)", async () => {
      const p = make();
      const deps = testDeps();
      let reached = 0;
      let captured: AgentDeps | undefined;
      const spy: AgentPlugin = { manifest: p.manifest, create: (d) => { captured = d; return p.create(d); } };
      deps.approval = async () => { reached++; return { decision: "answer", answers: { q: "a" } }; };
      createRegistry([spy]).create(spy.manifest.id, deps);
      const r = await captured!.approval({ askId: "w", toolName: "Ask", input: {}, mode: "worker", kind: "question", signal: new AbortController().signal });
      assert.equal(r.decision, "deny");
      assert.equal(reached, 0);
    });

    it("RunUsage allows null per field", () => {
      const u: RunUsage = { contextTokens: 5, contextWindow: null };
      assert.equal(u.contextWindow, null);
    });

    it("worker approval requests are denied without reaching the host", async () => {
      const p = make();
      let reached = 0;
      let captured: AgentDeps | undefined;
      const spy: AgentPlugin = { manifest: p.manifest, create: (deps) => { captured = deps; return p.create(deps); } };
      const deps = testDeps();
      deps.approval = async () => { reached++; return { decision: "allow" }; };
      createRegistry([spy]).create(spy.manifest.id, deps);
      const sig = new AbortController().signal;
      assert.equal((await captured!.approval({ askId: "a", toolName: "Bash", input: {}, mode: "worker", signal: sig })).decision, "deny");
      assert.equal(reached, 0);
      assert.equal((await captured!.approval({ askId: "b", toolName: "Bash", input: {}, mode: "interactive", signal: sig })).decision, "allow");
      assert.equal(reached, 1);
      for (const mode of [undefined, "other", "WORKER", null] as unknown as RunMode[]) {
        assert.equal((await captured!.approval({ askId: "c", toolName: "Bash", input: {}, mode, signal: sig })).decision, "deny");
      }
      assert.equal(reached, 1, "only mode === interactive reaches the host");
    });

    it("abort that wins the spawn race: the plugin stops the late child itself, and the host hears nothing after the terminal", async () => {
      const p = make();
      const deps = testDeps();
      let launches = 0, kills = 0;
      const spawns: string[] = [];
      deps.cli = { launch: async () => {
        launches++;
        await new Promise((r) => setTimeout(r, 30));
        return { stdout: (async function* () { /* none */ })(), write: async () => undefined, kill: async () => { kills++; }, exited: new Promise<number>(() => undefined) };
      } };
      const a = createRegistry([p]).create(p.manifest.id, deps);
      const ac = new AbortController();
      const h = a.start(baseRequest(p, { input: { text: "hold" }, hooks: { onSpawn: () => spawns.push("spawn"), onExit: () => spawns.push("exit") } }), ac.signal);
      ac.abort();
      const evs = await collect(h.events);
      assert.equal((evs.at(-1) as RunEnd).result.outcome, "cancelled");
      await h.close();
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(kills, launches, "every child that was launched is stopped by the plugin");
      assert.deepEqual(spawns.filter((x) => x === "spawn"), [], "no onSpawn reaches the host after the terminal");
      assert.ok(!spawns.includes("exit"));
    });

    for (const how of ["close", "abort"] as const) {
      it(`an unanswered permission request is cancelled (its signal aborts) when the run ${how}s`, async () => {
        const p = make();
        const deps = testDeps();
        let seen: AbortSignal | undefined;
        let settled = false;
        deps.approval = (req) => new Promise((resolve) => {
          seen = req.signal;
          req.signal.addEventListener("abort", () => { settled = true; resolve({ decision: "deny" }); }, { once: true });
        });
        const a = createRegistry([p]).create(p.manifest.id, deps);
        const ac = new AbortController();
        const h = a.start(baseRequest(p, { mode: "interactive" }), ac.signal);
        await h.send({ text: askText("hang") });
        for (let i = 0; i < 100 && !seen; i++) await new Promise((r) => setTimeout(r, 5));
        assert.ok(seen, "the question reached the host");
        assert.equal(seen.aborted, false);
        if (how === "close") await h.close(); else ac.abort();
        for (let i = 0; i < 100 && !seen.aborted; i++) await new Promise((r) => setTimeout(r, 5));
        assert.equal(seen.aborted, true, "the question's signal is aborted by the plugin");
        assert.equal(settled, true);
        await h.close();
      });
    }
  });
}
