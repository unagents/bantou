// #84: 同期 message の fixture（test/fixtures/catalog-sync）と、受け側の判定（登録 Center だけ・rev 不一致・応答順・別 peer・旧スキーマ）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as now from "../dist/index.js";

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/catalog-sync/${n}.json`, import.meta.url), "utf8"));
const C = "center-peer";
const applied = { catalogId: "cat-1", revision: 4 };
const ctx = { registeredCenter: C, applied };

test("fixture の同期 message は guard を通る", () => {
  assert.equal(now.isCatalogSyncNotice(fx("notice")), true);
  assert.equal(now.isCatalogQuery(fx("query-first")), true);
  assert.equal(now.isCatalogQuery(fx("query-applied")), true);
  for (const n of ["response-unchanged", "response-delta", "response-snapshot"]) assert.equal(now.isCatalogResponse(fx(n)), true, n);
  assert.equal(now.isCatalogState(fx("state")), true);
  assert.equal(now.classifyLaunch(fx("launch-v2")).kind !== undefined, true);
  assert.equal(now.isLaunchMessage(fx("launch-v2")), true);
});

test("catalog-state: 適用 rev とプラグイン準備状態は別の項目。通知を受けただけでは rev を進めない", () => {
  const s = fx("state");
  assert.equal(s.revision, 5);
  assert.deepEqual(s.plugins.map((p) => p.state), ["ready", "preparing", "failed"]);
  assert.equal(now.isCatalogState({ ...s, plugins: [{ pluginId: "jai", state: "failed" }] }), false, "failed は理由が要る");
  assert.equal(now.isCatalogState({ ...s, plugins: [{ pluginId: "jai", state: "ready", reason: "x" }] }), false);
  const n = now.checkCatalogSyncNotice(ctx, C, fx("notice"));
  assert.deepEqual(n, { ok: true, action: "ask" });
});

test("entry 本文: HTTPS 版一覧の配布元・版・成果物 hash・実行設定・info のスナップショット", () => {
  const e = fx("entry");
  assert.equal(now.isCatalogEntry(e), true);
  assert.equal(now.isCatalogEntry(fx("entry-disabled")), true, "enabled:false の entry も artifacts を持つ");
  for (const r of [fx("response-delta").changes[0].entry, ...fx("response-snapshot").plugins]) assert.equal(now.isCatalogEntry(r), true);
  const bad = [
    { schemaVersion: 2 }, { schemaVersion: undefined }, { enabled: "yes" },
    { source: { type: "https", url: "http://example.com/v.json" } }, { source: { type: "https", url: "https://u:p@example.com/v.json" } }, { source: { type: "https", url: "file:///x" } }, { source: {} }, { source: { url: "https://example.com/v.json" } }, { source: { type: "http", url: "https://example.com/v.json" } }, { source: { versionListUrl: "https://example.com/v.json" } }, { source: { type: "https", url: "https://example.com/v.json", token: "t" } },
    { pluginVersion: "^1.2.3" }, { pluginVersion: undefined }, { contractVersion: "" },
    { artifacts: [] }, { artifacts: [{ os: "linux", cpu: "x64", artifactId: "a", sha256: "xyz" }] }, { artifacts: [{ os: "linux", cpu: "x64", artifactId: "a", sha256: "A".repeat(64) }] },
    { execution: { ...e.execution, env: { A: "1" } } }, { execution: { ...e.execution, command: "sh" } }, { execution: { ...e.execution, startupTimeoutMs: 0 } }, { execution: { ...e.execution, modes: [] } },
    { execution: { ...e.execution, settings: { token: "t" } } }, { env: {} }, { secret: "s" },
    { info: { models: [{ modelId: "a", label: "A" }, { modelId: "a", label: "B" }], capabilities: [] } }, { info: { models: [], capabilities: [1] } }, { info: { models: [{ modelId: "bad id", label: "x" }], capabilities: [] } },
    { a: { env: {} } }, { Env: {} }, { apiKey: "k" }, { api_key: "k" }, { ref: "local" }, { info: { ...e.info, ref: "local" } }, { info: { ...e.info, apiKey: "k" } },
    { execution: { ...e.execution, settings: { x: { y: [{ Token: "t" }] } } } }, { source: { type: "https", url: "https://example.com/v.json", Auth: "x" } },
    { source: { type: "https", url: "https://example.com/v.json?token=t" } }, { source: { type: "https", url: "https://example.com/v.json#f" } }, { source: { type: "https", url: "https://example.com/v.json?" } },
    { artifacts: [e.artifacts[0], { ...e.artifacts[0], artifactId: "dup" }] },
  ];
  bad.forEach((b, i) => assert.equal(now.isCatalogEntry({ ...e, ...b }), false, `bad ${i}`));
  assert.equal(now.isCatalogEntry({ ...e, info: undefined }), true, "info は任意");
  assert.equal(now.isCatalogEntry({ ...e, future: 1 }), true, "未知の追加キーは保つ");
  assert.equal(now.isCatalogEntry({ ...e, enabled: false }), true, "enabled:false でも artifacts がある");
  assert.equal(now.isCatalogEntry({ ...e, enabled: false, artifacts: [] }), false, "enabled:false でも artifacts は必須");
  assert.equal(now.isCatalogEntry({ ...e, artifacts: [e.artifacts[0], { ...e.artifacts[0], libc: "musl", artifactId: "m" }] }), true, "libc が違えば別の対象");
});

test("応答の判定: 登録 Center だけ・要求中の requestId だけ", () => {
  const unchanged = fx("response-unchanged");
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q2", unchanged), { ok: true, action: "keep" });
  assert.deepEqual(now.checkCatalogResponse(ctx, "other", "q2", unchanged), { ok: false, reason: "other-peer" });
  assert.deepEqual(now.checkCatalogResponse({ applied }, C, "q2", unchanged), { ok: false, reason: "unregistered-center" });
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q3", unchanged), { ok: false, reason: "request-mismatch" }, "応答の順の逆転: 新しい要求中に古い応答");
  assert.deepEqual(now.checkCatalogResponse(ctx, C, undefined, unchanged), { ok: false, reason: "request-mismatch" }, "要求していない応答");
});

test("応答の判定: rev 不一致・差分の欠落は完全版へ・古い rev は適用しない", () => {
  const delta = fx("response-delta");
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q2", delta), { ok: true, action: "apply-delta" });
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 3 } }, C, "q2", delta), { ok: false, reason: "needs-snapshot" }, "欠落");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-2", revision: 4 } }, C, "q2", delta), { ok: false, reason: "needs-snapshot" }, "catalogId 変更");
  assert.deepEqual(now.checkCatalogResponse({ registeredCenter: C }, C, "q2", delta), { ok: false, reason: "needs-snapshot" }, "初回に差分");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 9 } }, C, "q2", delta), { ok: false, reason: "stale-revision" });
  const unchanged = fx("response-unchanged");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 3 } }, C, "q2", unchanged), { ok: false, reason: "revision-mismatch" });
  const snap = fx("response-snapshot");
  assert.deepEqual(now.checkCatalogResponse({ registeredCenter: C }, C, "q1", snap), { ok: true, action: "replace" }, "初回は完全版");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-9", revision: 99 } }, C, "q1", snap), { ok: true, action: "replace" }, "catalogId 変更は完全版で置換");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 9 } }, C, "q1", snap), { ok: false, reason: "stale-revision" });
});

test("通知の判定: 別 peer は読まない・同 rev は取り直さない・落とした通知は再接続／日次の query で復旧できる形", () => {
  const n = fx("notice");
  assert.deepEqual(now.checkCatalogSyncNotice(ctx, "other", n), { ok: false, reason: "other-peer" });
  assert.deepEqual(now.checkCatalogSyncNotice({ applied }, C, n), { ok: false, reason: "unregistered-center" });
  assert.deepEqual(now.checkCatalogSyncNotice({ ...ctx, applied: { catalogId: "cat-1", revision: 5 } }, C, n), { ok: true, action: "up-to-date" });
  assert.deepEqual(now.checkCatalogSyncNotice({ registeredCenter: C }, C, n), { ok: true, action: "ask" });
  // 通知が無くても、適用済みの pair を載せた query（再接続・日次）で同じ応答が得られる
  assert.equal(now.isCatalogQuery(fx("query-applied")), true);
});

test("旧スキーマに新しい要求を送らない判定", () => {
  const sel = fx("selection-v2");
  const v1only = fx("capabilities-v1-only");
  const v2 = fx("capabilities-v2");
  assert.deepEqual(now.checkAgentSelection(v1only, sel), { ok: false, reason: "unsupported-server" }, "launchSchemaVersions 無し = [1]");
  assert.deepEqual(now.checkAgentSelection(undefined, sel), { ok: false, reason: "unsupported-server" }, "能力なし（2.4.0 以前）");
  assert.deepEqual(now.checkAgentSelection({ ...v2, launchSchemaVersions: [1] }, sel), { ok: false, reason: "unsupported-server" });
  assert.deepEqual(now.checkAgentSelection(v2, sel), { ok: true });
  assert.equal(now.supportsLaunchSchema(v1only, 2), false);
  assert.equal(now.supportsLaunchSchema(v2, 2), true);
  assert.equal(now.supportsCatalogSync(v1only), false, "catalogSync 無しの Server に catalog message を送らない");
  assert.equal(now.supportsCatalogSync(v2), true);
  // 版 2 の選択を版 1 に落とさない: version 1 に pluginVersion / catalogRevision を足した物は拒否
  const lowered = { ...sel, version: 1 };
  assert.equal(now.parseAgentSelection(lowered).ok, false);
});

test("info.configSchema は禁止キーの検査の外（型の記述）。settings（値）と他の項目は今のまま", () => {
  const e = fx("entry");
  const props = { path: { type: "string" }, auth: { type: "string" }, token: { type: "string" } };
  const withSchema = (configSchema) => ({ ...e, info: { ...e.info, configSchema } });
  assert.equal(now.isCatalogEntry(withSchema({ type: "object", properties: props })), true, "configSchema の properties に path / auth / token");
  assert.equal(now.isPluginInfoSnapshot({ ...e.info, configSchema: { type: "object", properties: props } }), true);
  assert.equal(now.isCatalogEntry({ ...e, execution: { ...e.execution, settings: { path: "x" } } }), false, "settings の path");
  assert.equal(now.isCatalogEntry({ ...e, execution: { ...e.execution, settings: { nested: { token: "x" } } } }), false, "settings の token");
  assert.equal(now.isCatalogEntry({ ...e, info: { ...e.info, auth: "x" } }), false, "info の他の項目");
  assert.equal(now.isCatalogEntry(withSchema({ ref: "x" })), false, "configSchema 直下の ref");
  assert.equal(now.isCatalogEntry(withSchema("x")), false, "configSchema は object");
});
