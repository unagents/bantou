import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { catalogFor, catalogRefreshIdle, refreshCodexCatalog, resetCatalogsForTest, CODEX_CATALOG_MIN_INTERVAL_MS } from "../src/agent-catalogs.js";

beforeEach(() => resetCatalogsForTest());

test("codex の一覧: 初回は取り、間隔内は取り直さず、失敗は固定の一覧のまま（理由は log）", async () => {
  const fixed = catalogFor("codex");
  assert.ok(fixed);
  const logs: string[] = [];
  let calls = 0;
  const extended = { ...fixed, models: [...fixed.models, { ...fixed.models[0]!, id: "extra-x", label: "Extra" }] };
  let t = 1000;
  const connect = (async () => (++calls === 1 ? { catalog: extended } : { catalog: fixed, extraError: { code: "failed", message: "boom" } })) as never;
  const go = () => { refreshCodexCatalog({ codexPath: "/x/codex", now: () => t, log: (m) => logs.push(m), connect }); return catalogRefreshIdle(); };
  await go();
  assert.ok(catalogFor("codex")?.models.some((m) => m.id === "extra-x"));
  t += 1000; await go();
  assert.equal(calls, 1, "間隔内は取り直さない");
  t += CODEX_CATALOG_MIN_INTERVAL_MS; await go();
  assert.equal(calls, 2);
  assert.ok(catalogFor("codex")?.models.some((m) => m.id === "extra-x"), "失敗しても前の一覧のまま");
  assert.ok(logs.some((l) => l.includes("boom")));
  refreshCodexCatalog({ codexPath: null, now: () => t + 10 * CODEX_CATALOG_MIN_INTERVAL_MS, connect });
  assert.equal(calls, 2, "実行 file が無ければ取らない");
});
