// AP10-1: 定義の既定モデル（defaultModelId）・既定の agent の決まり・保存と移行。合成の data だけ。
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { ModelCatalog } from "@agent-hand/bantou-agent-bridge/runtime";
import { createNamedAgentStore, DefaultAgentError, DefaultModelError, defaultAfterRemoval, oldestAgentId, resolveDefaultId, type NamedAgentRecord } from "../src/named-agents.js";
import { catalogFor, setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { fillDefaultModels, MODEL_BACKUP_SUFFIX } from "../src/agents-migrate.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "defmodel-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
// JAI の一覧は置き場の models.json から読む（#112）。この host に SDK が在っても結果が変わらない様、無い物として固定する
beforeEach(() => { setJaiModelsReaderForTest(() => null); });
afterEach(() => { setJaiModelsReaderForTest(null); });

const cat = (ids: string[], rec = ids[0]!): ModelCatalog => ({ schemaVersion: 1 as never, recommendedModelId: rec, models: ids.map((id) => ({ id, label: id, value: `v-${id}` })) as never });
const CATS: Record<string, ModelCatalog | null> = { claude: cat(["c-a", "c-b"], "c-b"), codex: cat(["x-a"]), jai: null };
const catalogOf = (k: string) => (CATS[k] ? { id: k, catalog: CATS[k]! } : { id: k, catalog: null });
const mk = (withCat = true) => {
  let i = 0;
  return createNamedAgentStore({ dir, newId: () => `a-${++i}`, check: async () => ({ ok: true, version: "9.9.9", resolvedPath: "" }) as never, ...(withCat ? { catalogOf: catalogOf as never } : {}) });
};
const file = () => join(dir, "agents.json");
const raw = async () => JSON.parse(await readFile(file(), "utf8")) as { version: number; agents: NamedAgentRecord[]; defaultAgentId?: string | null };
const rec = (id: string, extra: Partial<NamedAgentRecord> = {}): NamedAgentRecord => ({ id, name: id, kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", ...extra });
const put = (rows: unknown[], extra: object = {}, mode = 0o640) => writeFile(file(), JSON.stringify({ version: 2, agents: rows, ...extra }, null, 2) + "\n", { mode }).then(() => chmod(file(), mode));

test("1: 新規・編集は defaultModelId 必須。legacy・未知・別の plugin・空・catalog 無しは型付きで断る", async () => {
  const s = mk();
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { assert.ok(e instanceof DefaultModelError); return e.code; } };
  assert.equal(await code(s.create({ name: "n1", kind: "claude" })), "model_required");
  assert.equal(await code(s.create({ name: "n1", kind: "claude", defaultModelId: "" })), "model_required");
  assert.equal(await code(s.create({ name: "n1", kind: "claude", defaultModelId: "v-c-a" })), "unknown_model"); // value は id ではない
  assert.equal(await code(s.create({ name: "n1", kind: "claude", defaultModelId: "x-a" })), "unknown_model"); // 別の plugin の id
  assert.equal(await code(s.create({ name: "n1", kind: "claude", defaultModelId: { kind: "legacy", value: "old" } as never })), "unknown_model");
  assert.equal(await code(s.create({ name: "n1", kind: "jai", defaultModelId: "x" })), "catalog_unavailable");
  const a = await s.create({ name: "n1", kind: "claude", defaultModelId: "c-a" });
  assert.equal(a.defaultModelId, "c-a");
  assert.equal(await code(s.update(a.id, { defaultModelId: "zzz" })), "unknown_model");
  assert.equal((await s.update(a.id, { defaultModelId: "c-b" })).defaultModelId, "c-b");
  assert.equal((await s.update(a.id, { name: "n2" })).defaultModelId, "c-b"); // 指定が無ければ今の値のまま
  // 未定の行をモデルを触らず編集しても通る（store は未定のまま。推奨で埋めるのは GraphQL の補い）
  await put([rec("old1")]);
  const u = await mk().update("old1", { name: "x" });
  assert.equal(u.name, "x");
  assert.equal(u.defaultModelId, undefined);
});

test("2: 移行は欠けた行だけ。claude は共通 model が catalog の id / value なら一致、他は推奨。既存の値は変えない", async () => {
  await put([rec("claude"), rec("a-1", { defaultModelId: "c-a" }), rec("a-2", { kind: "codex" }), rec("a-3", { kind: "claude" })]);
  const r = fillDefaultModels({ dir, catalogOf: (k) => CATS[k], currentModel: "v-c-a" }); // value で一致 → c-a
  assert.deepEqual(r.filled.sort(), ["a-2", "a-3", "claude"]);
  const j = await raw();
  assert.deepEqual(j.agents.map((a) => a.defaultModelId), ["c-a", "c-a", "x-a", "c-a"]);
  assert.equal(j.version, 2);
  // 冪等
  const before = await readFile(file(), "utf8");
  assert.equal(fillDefaultModels({ dir, catalogOf: (k) => CATS[k], currentModel: "other" }).status, "unchanged");
  assert.equal(await readFile(file(), "utf8"), before);
  // catalog に無い共通 model → 推奨。id と同じ文字列は value ではないので一致しない（value とだけ照合）
  await put([rec("claude"), rec("a-1")]);
  fillDefaultModels({ dir, catalogOf: (k) => CATS[k], currentModel: "my-custom-model" });
  assert.deepEqual((await raw()).agents.map((a) => a.defaultModelId), ["c-b", "c-b"]);
  await put([rec("claude")]);
  fillDefaultModels({ dir, catalogOf: (k) => CATS[k], currentModel: "c-a" });
  assert.equal((await raw()).agents[0]!.defaultModelId, "c-b");
});

test("2: session の記録・他の key・既定は 1 つも変わらない", async () => {
  await put([rec("claude", { color: "sky", method: "browser" })], { defaultAgentId: "claude", future: { x: 1 } });
  const sess = JSON.stringify({ sessions: [{ id: "s1", agentId: "claude", model: "my-custom-model" }] });
  await writeFile(join(dir, "sessions.json"), sess);
  fillDefaultModels({ dir, catalogOf: (k) => CATS[k], currentModel: "my-custom-model" });
  assert.equal(await readFile(join(dir, "sessions.json"), "utf8"), sess);
  const j = await raw() as Record<string, unknown>;
  assert.deepEqual(j.future, { x: 1 });
  assert.equal(j.defaultAgentId, "claude");
  assert.equal((j.agents as NamedAgentRecord[])[0]!.color, "sky");
});

test("3: catalog が null の行は埋めず残し（未定）、catalog が得られた次の起動で埋める。別の値を入れない", async () => {
  await put([rec("a-1", { kind: "jai" }), rec("a-2", { kind: "codex" })]);
  const r = fillDefaultModels({ dir, catalogOf: (k) => CATS[k] });
  assert.deepEqual([r.filled, r.pending], [["a-2"], ["a-1"]]);
  assert.equal((await raw()).agents[0]!.defaultModelId, undefined);
  assert.equal(fillDefaultModels({ dir, catalogOf: (k) => CATS[k] }).status, "unchanged");
  const r2 = fillDefaultModels({ dir, catalogOf: (k) => (k === "jai" ? cat(["j-1"]) : CATS[k]) });
  assert.deepEqual(r2.filled, ["a-1"]);
  assert.equal((await raw()).agents[0]!.defaultModelId, "j-1");
  // 未定の行も list できる（行は残る）
  await put([rec("a-1", { kind: "jai" })]);
  assert.equal((await mk().list())[0]!.defaultModelId, undefined);
});

test("4: 既定の決まり（0 件 null・最初の追加で自動・複数は保つ・無効は最古・null は 0 件だけ）", async () => {
  const s = mk();
  assert.equal(await s.defaultId(), null);
  const a = await s.create({ name: "one", kind: "claude", defaultModelId: "c-a" });
  assert.equal(await s.defaultId(), a.id);
  const b = await s.create({ name: "two", kind: "codex", defaultModelId: "x-a" });
  assert.equal(await s.defaultId(), a.id); // 保つ
  await s.setDefault(b.id);
  await s.create({ name: "three", kind: "codex", defaultModelId: "x-a" });
  assert.equal(await s.defaultId(), b.id);
  await assert.rejects(s.setDefault(null), DefaultAgentError);
  assert.equal(await s.defaultId(), b.id);
  // 既定を消すと残りの最古
  assert.equal(await s.remove(b.id), true);
  assert.equal(await s.defaultId(), a.id);
  await s.remove(a.id);
  await s.remove("a-3");
  assert.equal(await s.defaultId(), null);
  assert.equal((await s.setDefault(null)).after, null); // 0 件なら許す
  // file の null・無い id は最古へ
  await put([rec("z", { createdAt: "2026-03-01T00:00:00Z" }), rec("y", { createdAt: "2026-02-01T00:00:00Z" })], { defaultAgentId: null });
  assert.equal(await mk().defaultId(), "y");
  await put([rec("z"), rec("y")], { defaultAgentId: "gone" });
  assert.equal(await mk().defaultId(), "y"); // 同じ createdAt は id の昇順
  // key が無い: claude の行が在ればその行（今の版の既定を保つ）。無ければ最古
  await put([rec("y", { createdAt: "2026-01-01T00:00:00Z" }), rec("claude", { createdAt: "2026-05-01T00:00:00Z" })]);
  assert.equal(await mk().defaultId(), "claude");
  await put([rec("z", { createdAt: "2026-03-01T00:00:00Z" }), rec("y", { createdAt: "2026-02-01T00:00:00Z" })]);
  assert.equal(await mk().defaultId(), "y");
  // null は claude の行が在っても最古
  await put([rec("y", { createdAt: "2026-01-01T00:00:00Z" }), rec("claude", { createdAt: "2026-05-01T00:00:00Z" })], { defaultAgentId: null });
  assert.equal(await mk().defaultId(), "y");
  assert.equal(resolveDefaultId([rec("claude"), rec("a")], undefined), "claude");
});

test("4: createdAt が無い・壊れた行の順と、行を消した後の既定（純関数）", () => {
  const rows = [rec("b", { createdAt: undefined as never }), rec("a", { createdAt: "not-a-date" }), rec("d", { createdAt: "2026-05-01T00:00:00Z" }), rec("c", { createdAt: "2026-05-01T00:00:00Z" })];
  assert.equal(oldestAgentId(rows), "c"); // 読める日付が先。同じなら id 昇順
  assert.equal(oldestAgentId([rows[0]!, rows[1]!]), "a"); // 全部壊れていれば id 昇順
  assert.equal(oldestAgentId([]), null);
  assert.equal(resolveDefaultId(rows, "d"), "d");
  assert.equal(resolveDefaultId(rows, "none"), "c");
  assert.equal(resolveDefaultId([], "x"), null);
  assert.equal(defaultAfterRemoval(rows, "c", "c"), "d");
  assert.equal(defaultAfterRemoval(rows, "b", "d"), "d");
  assert.equal(defaultAfterRemoval([rec("only")], "only", "only"), null);
});

test("6: 保存は mode を保ち、移行の backup は 1 つ（上書きしない・同じ mode）。壊れた一時 file が残っていても動く", async () => {
  await put([rec("claude")], {}, 0o640);
  await writeFile(`${file()}.123.abcdef.tmp`, "{broken");
  fillDefaultModels({ dir, catalogOf: (k) => CATS[k] });
  const bak = file() + MODEL_BACKUP_SUFFIX;
  assert.equal((await stat(file())).mode & 0o777, 0o640);
  assert.equal((await stat(bak)).mode & 0o777, 0o640);
  const orig = JSON.parse(await readFile(bak, "utf8"));
  assert.equal(orig.agents[0].defaultModelId, undefined);
  assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
  // 2 回目の移行（別の行が増えた後）でも backup は最初のまま
  const s = mk();
  await s.create({ name: "two", kind: "codex", defaultModelId: "x-a" });
  assert.equal((await stat(file())).mode & 0o777, 0o640);
  await put([rec("claude"), rec("q", { kind: "codex" })], {}, 0o640);
  fillDefaultModels({ dir, catalogOf: (k) => CATS[k] });
  assert.deepEqual(JSON.parse(await readFile(bak, "utf8")), orig);
});

test("6: 並行の create・remove・update で行が消えない・重ならない", async () => {
  const s = mk();
  const first = await s.create({ name: "base", kind: "claude", defaultModelId: "c-a" });
  const names = Array.from({ length: 12 }, (_, i) => `n${i}`);
  await Promise.all([
    ...names.map((n) => s.create({ name: n, kind: "codex", defaultModelId: "x-a" })),
    s.update(first.id, { color: "rose" }),
    s.setDefault(first.id),
  ]);
  let j = await raw();
  assert.equal(j.agents.length, 13);
  assert.equal(new Set(j.agents.map((a) => a.id)).size, 13);
  assert.equal(j.defaultAgentId, first.id);
  const victims = j.agents.slice(1, 7).map((a) => a.id);
  await Promise.all([...victims.map((v) => s.remove(v)), s.create({ name: "late", kind: "claude", defaultModelId: "c-b" })]);
  j = await raw();
  assert.equal(j.agents.length, 13 - 6 + 1);
  assert.ok(victims.every((v) => !j.agents.some((a) => a.id === v)));
  assert.equal(j.defaultAgentId, first.id);
});

test("7: version は 2 のまま・defaultModelId は任意の項目。落ちた後も再移行で埋め直せる", async () => {
  await put([rec("claude")]);
  fillDefaultModels({ dir, catalogOf: (k) => CATS[k] });
  assert.equal((await raw()).version, 2);
  // 古い版が書き戻して項目が落ちた状態
  const j = await raw();
  delete j.agents[0]!.defaultModelId;
  await writeFile(file(), JSON.stringify(j));
  assert.equal((await mk().list()).length, 1); // 欠けていても読める
  assert.deepEqual(fillDefaultModels({ dir, catalogOf: (k) => CATS[k] }).filled, ["claude"]);
});

test("#10: モデルを触らない編集は、今の id が catalog に無くても名前・path・色を通し、id は残す。項目が在る時だけ検証する", async () => {
  await put([rec("gone", { defaultModelId: "no-longer" })]);
  const s = mk();
  const u = await s.update("gone", { name: "renamed", color: "rose" });
  assert.equal(u.name, "renamed");
  assert.equal(u.color, "rose");
  assert.equal(u.defaultModelId, "no-longer");
  assert.equal((await raw()).agents[0]!.defaultModelId, "no-longer");
  // catalog が無い種類でも通る
  await put([rec("j", { kind: "jai", defaultModelId: "whatever" })]);
  assert.equal((await mk().update("j", { name: "j2" })).defaultModelId, "whatever");
  // 項目が在れば検証する
  await put([rec("gone", { defaultModelId: "no-longer" })]);
  await assert.rejects(mk().update("gone", { defaultModelId: "zzz" }), DefaultModelError);
  assert.equal((await mk().update("gone", { defaultModelId: "c-a" })).defaultModelId, "c-a");
});

test("#10: modelForUpdate: 項目が無ければ今の id は検証しない・未定は catalog が在れば推奨、無ければ未定のまま。項目が在って null・空は model_required", async () => {
  const { modelForUpdate } = await import("../src/agent-model-input.js");
  assert.equal(modelForUpdate("claude", "no-longer", {}), undefined);
  assert.equal(modelForUpdate("claude", undefined, {}), catalogFor("claude")!.recommendedModelId);
  assert.equal(modelForUpdate("jai", undefined, {}), undefined);
  assert.equal(modelForUpdate("claude", "x", { defaultModelId: "c-a" }), "c-a");
  for (const v of [null, "", "  "]) assert.throws(() => modelForUpdate("claude", "x", { defaultModelId: v }), DefaultModelError);
});
