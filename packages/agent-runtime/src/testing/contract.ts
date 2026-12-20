/** 契約 test。claude・codex・jai の plugin も `runContractSuite(() => plugin)` でそのまま通す。test 用の入口。 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentDeps, AgentPlugin, RunRequest } from "../contract.ts";
import type { RunEnd, RunUsage, RuntimeEvent } from "../events.ts";
import { createRegistry } from "../registry.ts";
import { testDeps } from "./dummies.ts";

export function baseRequest(plugin: AgentPlugin, over: Partial<RunRequest> = {}): RunRequest {
  return {
    mode: "worker", cwd: "/tmp", profileRef: "p", modelValue: plugin.manifest.catalog?.models[0]?.value ?? "model", env: {},
    permissionPolicy: { mode: "default" }, input: { text: "hi" }, ...over,
  };
}

async function collect(it: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const out: RuntimeEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

export function runContractSuite(name: string, make: () => AgentPlugin): void {
  describe(`contract: ${name}`, () => {
    const inst = () => { const p = make(); return { p, a: createRegistry([p]).create(p.manifest.id, testDeps()) }; };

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
      await h.send({ text: "two" });
      const it = h.events[Symbol.asyncIterator]();
      const texts: string[] = [];
      while (texts.length < 2) {
        const r = await it.next();
        if (r.value.kind === "assistant_block") texts.push(r.value.text);
      }
      assert.deepEqual(texts, ["echo:hi", "echo:two"]);
      await Promise.all([h.close(), h.close()]);
      await h.close();
      const rest: RuntimeEvent[] = [];
      for (let r = await it.next(); !r.done; r = await it.next()) rest.push(r.value);
      assert.equal(rest.filter((e) => e.kind === "run_end").length, 1);
      assert.equal(rest.at(-1)?.kind, "run_end");
      assert.equal((rest.at(-1) as RunEnd).result.outcome, "cancelled");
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

    it("passes modelValue through without checking the catalog (unknown value and null)", async () => {
      const { p, a } = inst();
      for (const modelValue of ["not-in-catalog", null]) {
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
    });
  });
}
