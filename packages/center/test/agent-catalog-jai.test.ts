// #112: JAI の model catalog が center の共通の口（catalogFor / selectionSourceOf / resolveExplicit）から引ける事。合成の data だけ（本物の model 名は使わない）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { catalogFor, selectionSourceOf, setJaiModelsReaderForTest, JAI_CATALOG_TTL_MS } from "../src/agent-catalogs.js";
import { resolveExplicit } from "../src/session-model.js";
import { modelForCreate } from "../src/agent-model-input.js";

const MODELS = {
  schemaVersion: 1,
  recommendedModelId: "jai-b",
  models: [
    { id: "jai-a", label: "Model A", value: "synthetic-model-a" },
    { id: "jai-b", label: "Model B", value: "synthetic-model-b" },
  ],
};

const ENV_KEYS = ["JAI_SDK_DIR", "JAI_SDK_HOME"] as const;
let saved: Record<string, string | undefined> = {};
let dir: string;
beforeEach(async () => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "jai-catalog-"));
  setJaiModelsReaderForTest(null);
});
afterEach(async () => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  setJaiModelsReaderForTest(null);
  await rm(dir, { recursive: true, force: true });
});

test("models.json が在れば、JAI の一覧が共通の口から引ける（id → value の解決まで）", () => {
  setJaiModelsReaderForTest(() => MODELS);
  const cat = catalogFor("jai");
  assert.ok(cat, "catalog が null でない");
  assert.deepEqual(cat.models.map((m) => m.id), ["jai-a", "jai-b"]);
  assert.equal(cat.recommendedModelId, "jai-b");
  assert.equal(selectionSourceOf("jai").catalog, cat);
  assert.equal(modelForCreate("jai", {}), "jai-b");
  const r = resolveExplicit("jai", "jai-a");
  assert.deepEqual({ id: r.id, value: r.value, listed: r.listed }, { id: "jai-a", value: "synthetic-model-a", listed: true });
  assert.throws(() => resolveExplicit("jai", "no-such-model"), /一覧に無い/);
});

test("models.json が無い・壊れている時は null（選べない）で、投げない", () => {
  setJaiModelsReaderForTest(() => null);
  assert.equal(catalogFor("jai"), null);
  setJaiModelsReaderForTest(() => ({ schemaVersion: 1, models: "broken" }));
  assert.equal(catalogFor("jai"), null);
  setJaiModelsReaderForTest(() => { throw new Error("boom"); });
  assert.equal(catalogFor("jai"), null);
  assert.equal(selectionSourceOf("jai").catalog, null);
});

test("読み元を差し替えなくても、SDK の dir（JAI_SDK_DIR）の models.json を実 file から読む", async () => {
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(join(dir, "dist", "index.js"), "export {};\n");
  await writeFile(join(dir, "models.json"), JSON.stringify(MODELS));
  process.env.JAI_SDK_DIR = dir;
  setJaiModelsReaderForTest(null); // 覚えを消す
  const cat = catalogFor("jai");
  assert.ok(cat, "実 file から読めた");
  assert.equal(cat.models.find((m) => m.id === "jai-a")?.value, "synthetic-model-a");
});

test("読みは短く覚える（続けて引いても読み元は 1 回）", () => {
  let calls = 0;
  setJaiModelsReaderForTest(() => { calls++; return MODELS; });
  catalogFor("jai"); catalogFor("jai"); selectionSourceOf("jai");
  assert.equal(calls, 1);
  assert.ok(JAI_CATALOG_TTL_MS > 0 && JAI_CATALOG_TTL_MS <= 10_000, "SDK を置いた後、起こし直さずに数秒で出る長さ");
});
