/**
 * claude 本体からモデルの一覧を取る口（src/plugins/claude/model-list-fetch.ts、#160）の test。
 * 本物の claude は起こさない。偽の claude（fixtures/fake-claude-models.mjs）を起こす。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeCatalogWithModelList } from "../../../src/plugins/claude/model-list-fetch.ts";
import { claudeCatalog } from "../../../src/plugins/claude/catalog.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-models.mjs", import.meta.url));
let dir = "";
let n = 0;
before(() => { dir = mkdtempSync(join(tmpdir(), "claude-model-list-")); });
after(() => { rmSync(dir, { recursive: true, force: true }); });

const ROWS = [
  { value: "default", displayName: "Default (recommended)", description: "d" },
  { value: "opus", displayName: "Opus 5.6", resolvedModel: "claude-opus-5-6" },
  { value: "fable", displayName: "Fable 5.2" },
  { value: "sonnet", displayName: "Sonnet 5.6" },
  { value: "claude-opus-5-5", displayName: "Opus 5.5", overflow: true },
];

async function run(env: Record<string, string>, opts: { timeoutMs?: number } = {}) {
  const logPath = join(dir, `log-${++n}.jsonl`);
  const warns: string[] = [];
  const r = await claudeCatalogWithModelList(
    { claudePath: process.execPath, prefixArgs: [FAKE], cwd: process.cwd(), env: { ...process.env, FAKE_MODELS_LOG: logPath, ...env } },
    { logger: { warn: (m) => warns.push(m) }, timeoutMs: opts.timeoutMs ?? 5000, closeGraceMs: 300, killGraceMs: 300 },
  );
  const log = readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { pid?: number; type?: string; subtype?: string });
  return { r, warns, log };
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("取得元の順で並べ、固定の行で取得元に無い物（haiku）は後ろへ残す。推奨は固定のまま", async () => {
  const { r, log } = await run({ FAKE_MODELS: JSON.stringify(ROWS) });
  assert.equal(r.extraError, undefined);
  assert.deepEqual(r.catalog.models.map((m) => m.id), ["default", "opus", "fable", "sonnet", "claude-opus-5-5", "haiku"]);
  assert.equal(r.catalog.models.find((m) => m.id === "sonnet")?.label, "Sonnet 5.6");
  assert.equal(r.catalog.recommendedModelId, claudeCatalog.recommendedModelId);
  for (const m of r.catalog.models) assert.equal(m.value, m.id);
});

test("送るのは initialize の 1 行だけ（prompt を送らない）。返った時には子は終わっている", async () => {
  const { log } = await run({ FAKE_MODELS: JSON.stringify(ROWS) });
  assert.equal(typeof log[0]!.pid, "number");
  assert.deepEqual(log.slice(1), [{ type: "control_request", subtype: "initialize" }]);
  assert.equal(alive(log[0]!.pid!), false);
});

test("答えが来ない: timeout。固定の一覧のまま返し、子を止める", async () => {
  const { r, warns, log } = await run({ FAKE_MODELS_MODE: "silent" }, { timeoutMs: 300 });
  assert.equal(r.extraError?.code, "timeout");
  assert.equal(r.catalog, claudeCatalog);
  assert.equal(warns.length, 1);
  assert.equal(alive(log[0]!.pid!), false);
});

test("error の答え・すぐ終わる子・使える行が無い答え: failed。固定の一覧のまま", async () => {
  const envs: Record<string, string>[] = [{ FAKE_MODELS_MODE: "error" }, { FAKE_MODELS_MODE: "exit" }, { FAKE_MODELS: "[]" }, { FAKE_MODELS: JSON.stringify([{ displayName: "no value" }]) }];
  for (const env of envs) {
    const { r, log } = await run(env);
    assert.equal(r.extraError?.code, "failed", JSON.stringify(env));
    assert.equal(r.catalog, claudeCatalog);
    assert.equal(alive(log[0]!.pid!), false);
  }
});

test("failed の理由は control の失敗の種類と文を持つ（どの失敗も同じ文にしない）", async () => {
  const { r, warns } = await run({ FAKE_MODELS_MODE: "error" });
  assert.equal(r.extraError?.code, "failed");
  assert.match(r.extraError!.message, /^error: /);
  assert.ok(r.extraError!.message.includes("nope"), r.extraError!.message);
  assert.notEqual(r.extraError!.message, "initialize failed");
  assert.ok(warns[0]!.includes("nope"));
});

test("実行 file が無い: failed（投げない・待ち続けない）", async () => {
  const r = await claudeCatalogWithModelList(
    { claudePath: join(dir, "no-such-claude"), cwd: process.cwd(), env: process.env },
    { timeoutMs: 2000, closeGraceMs: 200, killGraceMs: 200 },
  );
  assert.equal(r.extraError?.code, "failed");
  assert.equal(r.catalog, claudeCatalog);
});
