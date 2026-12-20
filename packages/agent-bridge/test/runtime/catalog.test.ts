import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyStoredModel, resolveStoredId, resolveNewSelection, resolveSelection, ModelSelectionError } from "../../src/runtime/catalog.ts";
import { extendCatalogFromModelList, fetchAllModelPages, mergeCatalog, modelsFromPages } from "../../src/runtime/model-list.ts";
import { validateCatalog, type ModelCatalog } from "../../src/runtime/manifest.ts";

const cat: ModelCatalog = { schemaVersion: 1, recommendedModelId: "a", models: [{ id: "a", label: "A", value: "a-v" }, { id: "b", label: "B", value: "b-v" }] };
const src = { id: "p1", catalog: cat };
const code = (c: string) => ({ name: "ModelSelectionError", code: c });

describe("resolveSelection", () => {
  it("id -> value", () => assert.equal(resolveSelection(src, "p1", "b"), "b-v"));
  it("rejects value as id", () => assert.throws(() => resolveSelection(src, "p1", "b-v"), code("unknown_model")));
  it("unknown id", () => assert.throws(() => resolveSelection(src, "p1", "zzz"), code("unknown_model")));
  it("wrong plugin", () => assert.throws(() => resolveSelection(src, "p2", "a"), code("wrong_plugin")));
  it("no catalog", () => assert.throws(() => resolveSelection({ id: "p1", catalog: null }, "p1", "a"), code("catalog_unavailable")));
  it("empty / missing", () => {
    for (const v of ["", "  ", null, undefined]) assert.throws(() => resolveSelection(src, "p1", v), code("model_required"));
  });
  it("legacy object is refused at runtime", () => {
    assert.throws(() => resolveNewSelection(src, "p1", { kind: "legacy", value: "a-v" } as never), code("unknown_model"));
    assert.equal(resolveNewSelection(src, "p1", "a"), "a-v");
  });
  it("error type", () => assert.ok(new ModelSelectionError("unknown_model", "x") instanceof Error));
});

describe("classifyStoredModel (stored string = value that was passed to the provider)", () => {
  it("value -> selected", () => assert.deepEqual(classifyStoredModel(cat, "b-v"), { kind: "selected", id: "b", value: "b-v" }));
  it("an id-looking string is NOT matched by id -> legacy", () => assert.deepEqual(classifyStoredModel(cat, "b"), { kind: "legacy", value: "b" }));
  it("swapped catalog {a->v-b},{b->a} with stored 'a' -> B (by value only)", () => {
    const sw: ModelCatalog = { schemaVersion: 1, recommendedModelId: "a", models: [{ id: "a", label: "A", value: "v-b" }, { id: "b", label: "B", value: "a" }] };
    assert.deepEqual(classifyStoredModel(sw, "a"), { kind: "selected", id: "b", value: "a" });
  });
  it("old value -> legacy (kept as is)", () => assert.deepEqual(classifyStoredModel(cat, "old-model"), { kind: "legacy", value: "old-model" }));
  it("no value -> unresolved", () => {
    for (const v of [null, undefined, "", " "]) assert.deepEqual(classifyStoredModel(cat, v), { kind: "unresolved" });
  });
  it("no catalog -> legacy", () => assert.deepEqual(classifyStoredModel(null, "x"), { kind: "legacy", value: "x" }));
});

describe("resolveStoredId", () => {
  it("id -> {id,value}", () => assert.deepEqual(resolveStoredId(cat, "b"), { id: "b", value: "b-v" }));
  it("an id removed from the catalog is an explicit error (no fallback)", () => assert.throws(() => resolveStoredId(cat, "gone"), code("unknown_model")));
  it("value is not an id", () => assert.throws(() => resolveStoredId(cat, "b-v"), code("unknown_model")));
  it("empty / no catalog", () => {
    assert.throws(() => resolveStoredId(cat, ""), code("model_required"));
    assert.throws(() => resolveStoredId(null, "a"), code("catalog_unavailable"));
  });
});

describe("validateCatalog rules", () => {
  const mk = (models: object[]) => ({ schemaVersion: 1, recommendedModelId: "a", models });
  const ok = { id: "a", label: "A", value: "a-v" };
  const bad = (m: object[]) => assert.throws(() => validateCatalog(mk(m)), { code: "invalid_manifest" });
  it("accepts a normal catalog", () => assert.doesNotThrow(() => validateCatalog(mk([ok]))));
  it("duplicated value", () => bad([ok, { id: "b", label: "B", value: "a-v" }]));
  it("surrounding spaces in id / label / value", () => {
    bad([{ ...ok, id: " a" }]); bad([{ ...ok, label: "A " }]); bad([{ ...ok, value: "a-v " }]);
  });
  it("control characters", () => {
    bad([{ ...ok, label: "A\u001b[31m" }]); bad([{ ...ok, label: "A\nB" }]); bad([{ ...ok, value: "a\u0000" }]);
  });
  it("length limits", () => {
    bad([{ ...ok, id: "a".repeat(201) }]); bad([{ ...ok, value: "v".repeat(201) }]); bad([{ ...ok, label: "L".repeat(101) }]);
    assert.doesNotThrow(() => validateCatalog(mk([{ id: "a", label: "L".repeat(100), value: "v".repeat(200) }])));
  });
  it("value / id must fit the model pattern", () => { bad([{ ...ok, value: "-x" }]); bad([{ ...ok, value: "a b" }]); bad([{ ...ok, id: "a/b" }]); });
});

const row = (id: string, o: object = {}) => ({ id, model: `${id}-m`, displayName: id.toUpperCase(), hidden: false, isDefault: false, ...o });
const warns = () => { const l: string[] = []; return { l, logger: { warn: (m: string) => void l.push(m) } }; };

describe("modelsFromPages", () => {
  it("drops hidden, broken and duplicate rows with reasons", () => {
    const { l, logger } = warns();
    const out = modelsFromPages([{ data: [row("x"), row("h", { hidden: true }), row("e", { displayName: " " }), { id: 1 }, null, row("x"), row("y", { model: "x-m" })] }, { data: "bad" }], logger);
    assert.deepEqual(out, [{ id: "x", label: "X", value: "x-m" }]);
    assert.equal(l.length, 6);
  });
  it("row without model is dropped (!str(model))", () => {
    const { l, logger } = warns();
    for (const m of [undefined, null, 5, "", " "]) assert.deepEqual(modelsFromPages([{ data: [row("x", { model: m })] }], logger), []);
    assert.equal(l.length, 5);
  });
  it("hidden that is not a boolean is dropped, true is hidden, false is shown", () => {
    const { l, logger } = warns();
    for (const h of ["true", 1, 0, null, "false", {}, []]) assert.deepEqual(modelsFromPages([{ data: [row("x", { hidden: h })] }], logger), [], String(h));
    assert.equal(l.length, 7);
    assert.deepEqual(modelsFromPages([{ data: [row("x", { hidden: true })] }]), []);
    assert.equal(modelsFromPages([{ data: [row("x", { hidden: false })] }]).length, 1);
  });
  it("rows that break the catalog rules are dropped; control characters never reach the log", () => {
    const { l, logger } = warns();
    const out = modelsFromPages([{ data: [row("x", { displayName: "A\u001b[2Jevil" }), row("x\u0007y"), row("ok", { model: "bad value" }), row("s", { displayName: " pad" }), row("long", { displayName: "L".repeat(101) })] }], logger);
    assert.deepEqual(out, []);
    assert.equal(l.length, 5);
    for (const m of l) assert.ok(!/[\u0000-\u001f\u007f]/.test(m), JSON.stringify(m));
  });
});

describe("mergeCatalog", () => {
  it("fixed wins on same id or value; extras sorted after fixed; dropped rows are logged", () => {
    const { l, logger } = warns();
    const m = mergeCatalog(cat, [{ id: "z", label: "Z", value: "z" }, { id: "a", label: "dup", value: "q" }, { id: "c", label: "C", value: "b-v" }, { id: "m", label: "M", value: "m" }], logger);
    assert.deepEqual(m.models.map((x) => x.id), ["a", "b", "m", "z"]);
    assert.equal(m.models[0].label, "A");
    assert.equal(l.length, 2);
  });
  it("the merged catalog always passes validateCatalog (dups among extras, bad rows dropped)", () => {
    const { l, logger } = warns();
    const m = mergeCatalog(cat, [
      { id: "x", label: "X", value: "x" }, { id: "x", label: "X2", value: "x2" }, { id: "y", label: "Y", value: "x" },
      { id: "bad id", label: "B", value: "b1" }, { id: "w", label: "W\n", value: "w" }, { id: "ok", label: "OK", value: "ok" },
    ], logger);
    assert.doesNotThrow(() => validateCatalog(m));
    assert.deepEqual(m.models.map((x) => x.id), ["a", "b", "ok", "x"]);
    assert.equal(l.length, 4);
  });
});

describe("paging", () => {
  it("2 pages + empty page", async () => {
    const calls: unknown[] = [];
    const pages: Record<string, object> = { "": { data: [row("n2")], nextCursor: "c1" }, c1: { data: [row("n1")], nextCursor: "c2" }, c2: { data: [] } };
    const r = await extendCatalogFromModelList(cat, async (p) => { calls.push(p); return pages[p.cursor ?? ""]; });
    assert.deepEqual(r.catalog.models.map((m) => m.id), ["a", "b", "n1", "n2"]);
    assert.equal(r.extraError, undefined);
    assert.equal(calls.length, 3);
  });
  it("repeated cursor -> fixed only + reason", async () => {
    const r = await extendCatalogFromModelList(cat, async () => ({ data: [row("n")], nextCursor: "same" }));
    assert.deepEqual(r.catalog, cat);
    assert.equal(r.extraError?.code, "cursor_loop");
  });
  it("page limit", async () => {
    let i = 0;
    const r = await fetchAllModelPages(async () => ({ data: [], nextCursor: `c${i++}` }), { maxPages: 3 });
    assert.equal(r.error?.code, "page_limit");
  });
  it("failure / -32601 / timeout -> fixed only", async () => {
    const f = await extendCatalogFromModelList(cat, async () => { throw new Error("boom"); });
    assert.equal(f.extraError?.code, "failed");
    const m = await extendCatalogFromModelList(cat, async () => { throw Object.assign(new Error("nf"), { code: -32601 }); });
    assert.equal(m.extraError?.code, "method_not_found");
    const t = await extendCatalogFromModelList(cat, () => new Promise(() => {}), { timeoutMs: 10 });
    assert.equal(t.extraError?.code, "timeout");
    for (const r of [f, m, t]) assert.deepEqual(r.catalog, cat);
  });
  it("failure on 2nd page discards partial extras", async () => {
    let n = 0;
    const r = await extendCatalogFromModelList(cat, async () => { if (n++) throw new Error("x"); return { data: [row("n")], nextCursor: "c" }; });
    assert.deepEqual(r.catalog, cat);
  });
  it("timeoutMs / maxPages of 0, NaN, negative fall back to the defaults", async () => {
    for (const bad of [0, NaN, -1, Infinity, "5" as never]) {
      let n = 0;
      const r = await fetchAllModelPages(async () => ({ data: [], nextCursor: n++ < 2 ? `c${n}` : null }), { timeoutMs: bad, maxPages: bad });
      assert.equal(r.error, undefined, String(bad));
      assert.equal(r.pages.length, 3);
    }
  });
  it("broken page shapes are a mid-way failure (fixed only), not a silent partial", async () => {
    const shapes: unknown[] = [null, "x", [], {}, { data: "x" }, { data: [], nextCursor: 5 }, { data: [], nextCursor: "" }, { data: [], nextCursor: {} }];
    for (const bad of shapes) {
      let n = 0;
      const r = await extendCatalogFromModelList(cat, async () => (n++ === 0 ? { data: [row("n")], nextCursor: "c" } : (bad as never)));
      assert.deepEqual(r.catalog, cat, JSON.stringify(bad));
      assert.equal(r.extraError?.code, "malformed_page", JSON.stringify(bad));
    }
  });
  it("call gets an AbortSignal that is aborted on timeout and on the caller's abort", async () => {
    let sig: AbortSignal | undefined;
    const t = await fetchAllModelPages((_p, s) => { sig = s; return new Promise(() => {}); }, { timeoutMs: 10 });
    assert.equal(t.error?.code, "timeout");
    assert.equal(sig?.aborted, true);
    const ac = new AbortController();
    const p = fetchAllModelPages((_p, s) => { sig = s; return new Promise(() => {}); }, { timeoutMs: 5000, signal: ac.signal });
    setTimeout(() => ac.abort(), 10);
    const r = await p;
    assert.equal(r.error?.code, "aborted");
    assert.equal(sig?.aborted, true);
    const pre = new AbortController(); pre.abort();
    assert.equal((await fetchAllModelPages(async () => ({ data: [] }), { signal: pre.signal })).error?.code, "aborted");
  });
  it("clearTimeout: the timer is cleared after a fast call (no pending timer)", async (t) => {
    const cleared: unknown[] = [];
    const realClear = globalThis.clearTimeout;
    t.mock.method(globalThis, "clearTimeout", (id: never) => { cleared.push(id); realClear(id); });
    await fetchAllModelPages(async () => ({ data: [] }), { timeoutMs: 60_000 });
    assert.equal(cleared.length, 1);
  });
  it("includeHidden defaults to false and is passed through when true", async () => {
    const got: unknown[] = [];
    await fetchAllModelPages(async (p) => { got.push(p.includeHidden); return { data: [] }; });
    await fetchAllModelPages(async (p) => { got.push(p.includeHidden); return { data: [] }; }, { includeHidden: true });
    assert.deepEqual(got, [false, true]);
  });
});

describe("validateCatalog: recommendedModelId", () => {
  const models = [{ id: "a", label: "A", value: "a-v" }, { id: "b", label: "B", value: "b-v" }];
  const rec = (r: unknown) => ({ schemaVersion: 1, ...(r === undefined ? {} : { recommendedModelId: r }), models });
  it("accepts a recommendation that is one of models", () => assert.equal(validateCatalog(rec("b")).recommendedModelId, "b"));
  it("missing recommendation", () => assert.throws(() => validateCatalog(rec(undefined)), { code: "invalid_manifest", message: /recommendedModelId/ }));
  it("empty recommendation", () => assert.throws(() => validateCatalog(rec("")), { code: "invalid_manifest", message: /recommendedModelId/ }));
  it("recommendation not in models (value is not an id)", () => {
    assert.throws(() => validateCatalog(rec("zzz")), { code: "invalid_manifest", message: /recommendedModelId/ });
    assert.throws(() => validateCatalog(rec("a-v")), { code: "invalid_manifest", message: /recommendedModelId/ });
  });
});
