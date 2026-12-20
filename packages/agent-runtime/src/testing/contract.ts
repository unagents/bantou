/** 契約 test。claude・codex・jai の plugin も `runContractSuite(() => plugin)` でそのまま通す。test 用の入口。 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentPlugin, RunRequest } from "../contract.ts";
import type { RuntimeEvent } from "../events.ts";
import { createRegistry } from "../registry.ts";
import { testDeps } from "./dummies.ts";

export function baseRequest(plugin: AgentPlugin, over: Partial<RunRequest> = {}): RunRequest {
  return {
    mode: "worker", cwd: "/tmp", profileRef: "p", modelValue: plugin.manifest.catalog.defaultModel,
    permissionPolicy: { mode: "deny" }, input: { text: "hi" }, ...over,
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
      const ends = evs.filter((e) => e.kind === "run_end");
      assert.equal(ends.length, 1);
      assert.equal(evs.at(-1)?.kind, "run_end");
      assert.equal((ends[0] as { outcome: string }).outcome, "ok");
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
      assert.equal((rest.at(-1) as { outcome: string }).outcome, "cancelled");
    });

    it("abort signal ends the run as cancelled", async () => {
      const { p, a } = inst();
      const ac = new AbortController();
      const h = a.start(baseRequest(p, { mode: "interactive" }), ac.signal);
      ac.abort();
      const evs = await collect(h.events);
      assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
      assert.equal((evs.at(-1) as { outcome: string }).outcome, "cancelled");
    });

    it("rejects model not in catalog", () => {
      const { p, a } = inst();
      assert.throws(() => a.start(baseRequest(p, { modelValue: "nope" }), new AbortController().signal), { code: "invalid_request" });
    });
  });
}
