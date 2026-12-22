// #84: Center と Server の同期 message の形の突き合わせ。protocol の fixture（Server の branch と同一）と、Server の test が組む message の形・
// Center が実際に出す message を、両側の guard（parseCatalogQuery / parseCatalogState / isCatalogResponse / checkCatalogResponse / checkCatalogSyncNotice）に通す。
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkCatalogResponse, checkCatalogSyncNotice, isCatalogResponse, isCatalogSyncNotice, parseCatalogQuery, parseCatalogState } from "@agent-hand/bantou-protocol";
import { createCatalogSync } from "../src/catalog-sync.ts";
import { createCatalogSyncTrigger } from "../src/catalog-sync-check.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";

const FX = new URL("../../protocol/test/fixtures/catalog-sync/", import.meta.url);
const fx = (n: string): any => JSON.parse(readFileSync(new URL(`${n}.json`, FX), "utf8"));
const tick = () => new Promise((r) => setTimeout(r, 20));
const S = "server-peer", C = "center-peer";

test("共有 fixture: query / state / response / notice が両側の guard を通り、受け側の判定も食い違わない", () => {
  assert.ok(readdirSync(FX).length >= 10);
  for (const n of ["query-first", "query-applied"]) assert.ok(parseCatalogQuery(JSON.stringify(fx(n))), n);
  assert.ok(parseCatalogState(JSON.stringify(fx("state"))));
  for (const n of ["response-unchanged", "response-delta", "response-snapshot"]) assert.equal(isCatalogResponse(fx(n)), true, n);
  assert.equal(isCatalogSyncNotice(fx("notice")), true);
  const ctx = { registeredCenter: C, applied: { catalogId: "cat-1", revision: 4 } };
  assert.deepEqual(checkCatalogSyncNotice(ctx, C, fx("notice")), { ok: true, action: "ask" });
  assert.deepEqual(checkCatalogResponse(ctx, C, "q2", fx("response-delta")), { ok: true, action: "apply-delta" });
});

// Server の test（catalog-sync.test.ts）が組む message の形（ent / res / snap / notice / 照会 / state）。
const serverEnt = (pluginId: string) => ({ pluginId, enabled: true, source: { type: "https", url: "https://dist.example.com/versions.json" }, pluginVersion: "1.0.0", artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "p.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 } });
const serverQuery = (extra: object = {}) => JSON.stringify({ protocol: "bantou", callType: "status", order: "catalog-query", requestId: "req-1", ...extra });
const serverState = { protocol: "bantou", callType: "status", order: "catalog-state", catalogId: "cat-1", revision: 3, plugins: [{ pluginId: "claude", state: "failed", reason: "準備の仕組みが無い（未実装）" }, { pluginId: "p", pluginVersion: "1.0.0", state: "ready" }] };

test("Server の形の message（entry・notice・query・state）を Center の guard が受ける", () => {
  assert.equal(isCatalogResponse({ protocol: "bantou", callType: "reply", order: "catalog-response", requestId: "r", kind: "snapshot", schemaVersion: 1, catalogId: "cat-1", revision: 3, plugins: [serverEnt("claude")] }), true);
  assert.equal(isCatalogSyncNotice({ protocol: "bantou", callType: "invoke", order: "catalog-sync", catalogId: "cat-1", revision: 3 }), true);
  assert.ok(parseCatalogQuery(serverQuery()), "初回（catalogId・revision 無し）");
  assert.ok(parseCatalogQuery(serverQuery({ catalogId: "cat-1", revision: 3 })));
  assert.ok(parseCatalogState(JSON.stringify(serverState)));
});

test("Center が実際に出す message（通知・snapshot・delta・unchanged）を Server の受け側（guard と check）が受ける", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cwire-"));
  const store = openPluginCatalogStore({ file: join(dir, "c.json"), newCatalogId: () => "c-1" });
  const sent: Array<{ to: string; m: any }> = [];
  let handler: any;
  const link = {
    sendCatalog: async (to: string, m: unknown) => void sent.push({ to, m }),
    onCatalogMessage: (fn: unknown) => { handler = fn; },
    listCapabilities: async () => ({ brokerError: null, servers: [{ name: S, connected: true, state: "known", version: "1", capabilities: { launchSchemaVersion: 1, agents: [], catalogSync: { version: 1 } } }] }),
  } as any;
  const svc = createCatalogSync({ store, link, trigger: createCatalogSyncTrigger(), registered: () => [S], retryBaseMs: 5 });
  try {
    const plugin = (id: string) => ({ pluginId: id, enabled: true, source: { type: "https", url: "https://example.test/z/versions.json" }, pluginVersion: "1.0.0", artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc" }, artifactId: "p-1.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} } });
    await store.mutate([{ op: "upsert", plugin: plugin("a") }]);
    await store.mutate([{ op: "upsert", plugin: plugin("b") }]);
    await tick();
    const notices = sent.filter((x) => x.m.order === "catalog-sync");
    assert.ok(notices.length > 0);
    for (const n of notices) {
      assert.equal(isCatalogSyncNotice(n.m), true);
      assert.deepEqual(checkCatalogSyncNotice({ registeredCenter: C }, C, n.m), { ok: true, action: "ask" });
    }
    sent.length = 0;
    const q = (o: object) => handler(S, { kind: "query", query: parseCatalogQuery(serverQuery(o)) });
    q({ requestId: "r1" }); q({ requestId: "r2", catalogId: "c-1", revision: 2 }); q({ requestId: "r3", catalogId: "c-1", revision: 1 });
    await tick();
    const by = Object.fromEntries(sent.map((x) => [x.m.requestId, x.m]));
    for (const id of ["r1", "r2", "r3"]) {
      assert.equal(isCatalogResponse(by[id]), true, id);
      assert.ok(isCatalogResponse(JSON.parse(JSON.stringify(by[id]))), `${id} は JSON を通っても同じ`);
    }
    assert.deepEqual(checkCatalogResponse({ registeredCenter: C }, C, "r1", by.r1), { ok: true, action: "replace" });
    const ap = { registeredCenter: C, applied: { catalogId: "c-1", revision: 2 } };
    assert.deepEqual(checkCatalogResponse(ap, C, "r2", by.r2), { ok: true, action: "keep" });
    assert.deepEqual(checkCatalogResponse({ registeredCenter: C, applied: { catalogId: "c-1", revision: 1 } }, C, "r3", by.r3), { ok: true, action: "apply-delta" });
    // Server の state を Center が受ける
    handler(S, { kind: "state", state: parseCatalogState(JSON.stringify({ ...serverState, catalogId: "c-1", revision: 2 })) });
    const st = svc.statuses().find((s) => s.server === S)!;
    assert.deepEqual(st.applied, { catalogId: "c-1", revision: 2 });
    assert.deepEqual(st.plugins.map((p) => p.state), ["failed", "ready"]);
  } finally { svc.close(); rmSync(dir, { recursive: true, force: true }); }
});
