import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRegistry, guardHandle, validateManifest, AgentRuntimeError, type AgentHandle, type RuntimeEvent } from "../src/index.ts";
import { dummyCli, dummyManifest, dummySdk } from "../src/testing/index.ts";

describe("registry", () => {
  it("lists fixed plugins", () => {
    const r = createRegistry([dummyCli(), dummySdk()]);
    assert.deepEqual(r.ids(), ["dummy-cli", "dummy-sdk"]);
  });
  it("unknown id -> unknown_agent", () => {
    const r = createRegistry([dummyCli()]);
    assert.throws(() => r.manifest("x"), (e) => e instanceof AgentRuntimeError && e.code === "unknown_agent");
  });
  it("duplicate id -> duplicate_agent", () => {
    assert.throws(() => createRegistry([dummyCli(), dummyCli()]), { code: "duplicate_agent" });
  });
  it("schemaVersion mismatch -> schema_version_mismatch", () => {
    const p = dummyCli();
    (p.manifest as { schemaVersion: number }).schemaVersion = 2;
    assert.throws(() => createRegistry([p]), { code: "schema_version_mismatch" });
  });
  it("invalid manifest shapes", () => {
    assert.throws(() => validateManifest({ ...dummyManifest("a", "cli"), transport: "x" }), { code: "invalid_manifest" });
    const m = dummyManifest("a", "cli");
    assert.throws(() => validateManifest({ ...m, catalog: { models: m.catalog.models, defaultModel: "zz" } }), { code: "invalid_manifest" });
  });
});

describe("guardHandle with a bad plugin", () => {
  it("synthesizes terminal when stream ends without one; drops duplicates", async () => {
    const bad = (evs: RuntimeEvent[]): AgentHandle => ({
      events: (async function* () { yield* evs; })(),
      send: async () => undefined, interrupt: async () => undefined, close: async () => undefined,
    });
    const collect = async (h: AgentHandle) => { const o: RuntimeEvent[] = []; for await (const e of h.events) o.push(e); return o; };
    const a = await collect(guardHandle(bad([{ kind: "turn_end", result: "success" }]), new AbortController().signal));
    assert.deepEqual(a.map((e) => e.kind), ["turn_end", "run_end"]);
    assert.equal((a[1] as { outcome: string }).outcome, "error");
    const b = await collect(guardHandle(bad([{ kind: "run_end", outcome: "ok" }, { kind: "run_end", outcome: "error" }]), new AbortController().signal));
    assert.equal(b.length, 1);
  });
});
