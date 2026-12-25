// #160: 起動後の初回の一覧が固定の 3 件のまま残らないように、まだ取れていない間だけ取得を上限つきで待つ。
// 取得の口は stub（本物の claude は起こさない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogFor, refreshClaudeCatalog, resetCatalogsForTest, setClaudeCatalogSource, settleFirstClaudeCatalog } from "../src/agent-catalogs.js";

const has = () => catalogFor("claude")?.models.some((m) => m.id === "extra-first") ?? false;

test("初回: 取得が走っている間は待ち、戻った時には取れた一覧になっている。取得済みの後は待たない", async () => {
  resetCatalogsForTest();
  try {
    const fixed = catalogFor("claude");
    assert.ok(fixed);
    const extended = { ...fixed, models: [...fixed.models, { ...fixed.models[0]!, id: "extra-first", label: "Extra" }] };
    await settleFirstClaudeCatalog(); // 取得が走っていなければ、すぐ戻る
    assert.equal(has(), false);
    setClaudeCatalogSource(() => "/x/claude");
    const connect = (async () => { await new Promise((r) => setTimeout(r, 60)); return { catalog: extended }; }) as never;
    refreshClaudeCatalog({ env: { PATH: "/bin" }, now: () => 1000, log: () => {}, connect });
    assert.equal(has(), false, "始めた直後は固定の一覧");
    await settleFirstClaudeCatalog(5000);
    assert.equal(has(), true, "待った後は取れた一覧");
    const t0 = Date.now();
    await settleFirstClaudeCatalog(5000);
    assert.ok(Date.now() - t0 < 1000, "取得済みの後は待たない");
  } finally {
    resetCatalogsForTest();
  }
});

test("取得が返らない時は、上限で戻る（固定の一覧のまま答える）", async () => {
  resetCatalogsForTest();
  try {
    setClaudeCatalogSource(() => "/x/claude");
    const connect = (() => new Promise(() => {})) as never;
    refreshClaudeCatalog({ env: { PATH: "/bin" }, now: () => 1000, log: () => {}, connect });
    const t0 = Date.now();
    await settleFirstClaudeCatalog(40);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(has(), false);
  } finally {
    resetCatalogsForTest();
  }
});
