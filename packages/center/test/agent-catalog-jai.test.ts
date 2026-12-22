// #112: JAI の model catalog が center の共通の口（catalogFor / selectionSourceOf / resolveExplicit）から引ける事。合成の data だけ（本物の model 名は使わない）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { catalogFor, resetCatalogsForTest, selectionSourceOf, setJaiModelsReaderForTest, JAI_CATALOG_TTL_MS } from "../src/agent-catalogs.js";
import { launchRefusal, pinStoredModel, resolveExplicit } from "../src/session-model.js";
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

test("覚えが切れたら読み直す（TTL ちょうどで読み直し。時計が戻っても読み直す）", () => {
  let calls = 0;
  let t = 1_000_000;
  setJaiModelsReaderForTest(() => { calls++; return MODELS; }, { now: () => t });
  catalogFor("jai");
  t += JAI_CATALOG_TTL_MS - 1;
  catalogFor("jai");
  assert.equal(calls, 1, "TTL の中は読み直さない");
  t += 1;
  catalogFor("jai");
  assert.equal(calls, 2, "TTL ちょうどで読み直す");
  t -= 60_000;
  catalogFor("jai");
  assert.equal(calls, 3, "時計が戻ったら読み直す");
});

test("壊れている時は、理由の code だけを log に 1 回出す（中身・値は出さない。直ってまた壊れたら、また出す）", () => {
  const logs: string[] = [];
  let t = 1_000_000;
  let data: unknown = { schemaVersion: 1, models: [{ id: "jai-a", label: "Model A", value: "synthetic-model-a" }], recommendedModelId: "no-such-id" };
  setJaiModelsReaderForTest(() => data, { now: () => t, log: (m) => logs.push(m) });
  assert.equal(catalogFor("jai"), null);
  t += JAI_CATALOG_TTL_MS;
  assert.equal(catalogFor("jai"), null);
  assert.equal(logs.length, 1, "同じ理由は続けて出さない");
  assert.match(logs[0]!, /models\.json/);
  assert.doesNotMatch(logs[0]!, /synthetic-model|jai-a|no-such-id|Model A/, "中身・値を出さない");
  data = MODELS;
  t += JAI_CATALOG_TTL_MS;
  assert.ok(catalogFor("jai"));
  data = null;
  t += JAI_CATALOG_TTL_MS;
  assert.equal(catalogFor("jai"), null);
  assert.equal(logs.length, 1, "無いだけの時は log に出さない");
  data = { schemaVersion: 1, models: "broken" };
  t += JAI_CATALOG_TTL_MS;
  assert.equal(catalogFor("jai"), null);
  assert.equal(logs.length, 2, "直ってまた壊れたら、また出す");
});

test("resetCatalogsForTest は、差し替えた読み元も既定へ戻す（他の test へ漏らさない）", async () => {
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(join(dir, "dist", "index.js"), "export {};\n");
  process.env.JAI_SDK_DIR = dir; // models.json の無い SDK の dir（host の置き場に依らせない）
  setJaiModelsReaderForTest(() => MODELS);
  assert.ok(catalogFor("jai"));
  resetCatalogsForTest();
  assert.equal(catalogFor("jai"), null, "差し替えが残っていれば null にならない");
});

test("一覧が在る様になっても、既存の記録は今までの値で起動する（断るのは、値が無く id だけが一覧に無い時）", () => {
  type Rec = { modelId?: string; modelOverride?: true; agentConfig?: Record<string, unknown> };
  setJaiModelsReaderForTest(() => null);
  // 一覧が無い間の明示の指定: 値のまま通り、記録には id と値の両方に同じ物が入る
  const before = resolveExplicit("jai", "old-free-text");
  assert.deepEqual({ id: before.id, value: before.value, listed: before.listed }, { id: "old-free-text", value: "old-free-text", listed: null });
  assert.equal(launchRefusal("jai", "old-id-only", null), null, "一覧が無い間は id だけでも断らない");

  setJaiModelsReaderForTest(() => MODELS);
  assert.equal(launchRefusal("jai", "old-free-text", "old-free-text"), null, "値が在れば、一覧に無くても起動する");
  assert.equal(launchRefusal("jai", null, "old-free-text"), null);
  assert.equal(launchRefusal("jai", "jai-a", null), null, "一覧に在る id は通る");
  assert.match(launchRefusal("jai", "old-id-only", null) ?? "", /一覧に無いので起動しない/, "値が無く id だけが一覧に無い物は断る");

  // 起動の固定: 一覧に無い値の記録は触らない
  const r1: Rec = { modelId: "old-free-text", modelOverride: true, agentConfig: { model: "old-free-text" } };
  assert.equal(pinStoredModel("jai", r1), false);
  assert.deepEqual(r1, { modelId: "old-free-text", modelOverride: true, agentConfig: { model: "old-free-text" } });
  // 値に一覧の id を入れていた記録: id は引き直すが、起動の値は今までの物のまま（別の物に替えない）
  const r2: Rec = { modelId: "jai-a", agentConfig: { model: "jai-a" } };
  pinStoredModel("jai", r2);
  assert.equal(r2.agentConfig?.model, "jai-a");
  assert.equal(r2.modelId, "jai-a");
  // 値に一覧の value を入れていた記録: 値はそのまま
  const r3: Rec = { modelId: "synthetic-model-a", agentConfig: { model: "synthetic-model-a" } };
  pinStoredModel("jai", r3);
  assert.equal(r3.agentConfig?.model, "synthetic-model-a");
  assert.equal(launchRefusal("jai", r3.modelId, "synthetic-model-a"), null);
});
