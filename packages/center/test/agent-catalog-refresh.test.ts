import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { catalogFor, catalogRefreshIdle, refreshClaudeCatalog, refreshCodexCatalog, resetCatalogsForTest, setClaudeCatalogSource, CLAUDE_CATALOG_MIN_INTERVAL_MS, CODEX_CATALOG_MIN_INTERVAL_MS } from "../src/agent-catalogs.js";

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

test("claude の一覧（#160）: 口が未設定なら取らず、初回は取り、間隔内は取り直さず、失敗は前の一覧のまま（理由は log）", async () => {
  const fixed = catalogFor("claude");
  assert.ok(fixed);
  const logs: string[] = [];
  const paths: string[] = [];
  const envs: NodeJS.ProcessEnv[] = [];
  const extended = { ...fixed, models: [...fixed.models, { ...fixed.models[0]!, id: "extra-c", label: "Extra" }] };
  let t = 1000;
  const connect = (async (c: { claudePath: string; env: NodeJS.ProcessEnv }) => {
    paths.push(c.claudePath);
    envs.push(c.env);
    return paths.length === 1 ? { catalog: extended } : { catalog: fixed, extraError: { code: "failed", message: "boom" } };
  }) as never;
  const go = () => { refreshClaudeCatalog({ env: { PATH: "/bin", ANTHROPIC_API_KEY: "k", TMUX: "t" }, now: () => t, log: (m) => logs.push(m), connect }); return catalogRefreshIdle(); };
  await go();
  assert.equal(paths.length, 0, "口が未設定なら取らない");
  assert.ok(!catalogFor("claude")?.models.some((m) => m.id === "extra-c"));
  setClaudeCatalogSource(() => "/x/claude");
  await go();
  assert.deepEqual(paths, ["/x/claude"]);
  // env は session の起動と同じ決まり（ANTHROPIC_API_KEY・TMUX を渡さない。他は残す）
  assert.equal(envs[0]!.PATH, "/bin");
  assert.equal(envs[0]!.ANTHROPIC_API_KEY, undefined);
  assert.equal(envs[0]!.TMUX, undefined);
  assert.ok(catalogFor("claude")?.models.some((m) => m.id === "extra-c"));
  t += 1000; await go();
  assert.equal(paths.length, 1, "間隔内は取り直さない");
  t += CLAUDE_CATALOG_MIN_INTERVAL_MS; await go();
  assert.equal(paths.length, 2);
  assert.ok(catalogFor("claude")?.models.some((m) => m.id === "extra-c"), "失敗しても前の一覧のまま");
  assert.ok(logs.some((l) => l.includes("boom")));
  setClaudeCatalogSource(() => null);
  t += 10 * CLAUDE_CATALOG_MIN_INTERVAL_MS; await go();
  assert.equal(paths.length, 2, "実行 file が無ければ取らない");
});
