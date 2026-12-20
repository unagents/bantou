import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyStoredModel, resolveNewSelection, resolveSelection, ModelSelectionError } from "../src/catalog.ts";
import { extendCatalogFromModelList, fetchAllModelPages, mergeCatalog, modelsFromPages } from "../src/model-list.ts";
import type { ModelCatalog } from "../src/manifest.ts";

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

describe("classifyStoredModel", () => {
  it("id or value -> selected", () => {
    assert.deepEqual(classifyStoredModel(cat, "a"), { kind: "selected", id: "a", value: "a-v" });
    assert.deepEqual(classifyStoredModel(cat, "b-v"), { kind: "selected", id: "b", value: "b-v" });
  });
  it("old value -> legacy (kept as is)", () => assert.deepEqual(classifyStoredModel(cat, "old-model"), { kind: "legacy", value: "old-model" }));
  it("no value -> unresolved", () => {
    for (const v of [null, undefined, "", " "]) assert.deepEqual(classifyStoredModel(cat, v), { kind: "unresolved" });
  });
  it("no catalog -> legacy", () => assert.deepEqual(classifyStoredModel(null, "x"), { kind: "legacy", value: "x" }));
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
});

describe("mergeCatalog", () => {
  it("fixed wins on same id or value; extras sorted after fixed", () => {
    const m = mergeCatalog(cat, [{ id: "z", label: "Z", value: "z" }, { id: "a", label: "dup", value: "q" }, { id: "c", label: "C", value: "b-v" }, { id: "m", label: "M", value: "m" }]);
    assert.deepEqual(m.models.map((x) => x.id), ["a", "b", "m", "z"]);
    assert.equal(m.models[0].label, "A");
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
});
