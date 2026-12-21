import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCatalogSync } from "../src/catalog-sync.ts";
import { createCatalogSyncTrigger } from "../src/catalog-sync-check.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import type { CatalogState } from "@agent-hand/bantou-protocol";

const plugin = (id: string) => ({ pluginId: id, enabled: true, source: { type: "release", provider: "github", repo: "Acme/Zeta" }, pluginVersion: "1.0.0", artifacts: [{ target: "linux-x64-gnu", artifactId: "a.tgz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} } });
const tick = () => new Promise((r) => setTimeout(r, 20));

function setup(caps: Record<string, unknown>, registered = Object.keys(caps)) {
  const dir = mkdtempSync(join(tmpdir(), "csync-"));
  const store = openPluginCatalogStore({ file: join(dir, "c.json"), newCatalogId: () => "c-1" });
  const sent: Array<{ to: string; m: any }> = [];
  let handler: any;
  const link = {
    sendCatalog: async (to: string, m: unknown) => { sent.push({ to, m }); },
    onCatalogMessage: (fn: unknown) => { handler = fn; },
    listCapabilities: async () => ({ brokerError: null, servers: Object.entries(caps).map(([name, c]) => ({ name, connected: true, state: "known", version: "1", capabilities: c })) }),
  } as any;
  const trigger = createCatalogSyncTrigger();
  const svc = createCatalogSync({ store, link, trigger, registered: () => registered });
  const cleanup = () => { svc.close(); rmSync(dir, { recursive: true, force: true }); };
  return { store, sent, svc, trigger, cleanup, ask: (from: string, q: object) => handler(from, { kind: "query", query: { protocol: "bantou", callType: "status", order: "catalog-query", ...q } }), state: (from: string, s: CatalogState) => handler(from, { kind: "state", state: s }) };
}
const newCaps = { launchSchemaVersion: 1, agents: [], catalogSync: { version: 1 } } as any;
const oldCaps = { launchSchemaVersion: 1, agents: [] } as any;

test("照会: unchanged / delta / snapshot で requestId を付けて答える", async () => {
  const t = setup({ s1: newCaps });
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a") }]);
    await t.store.mutate([{ op: "upsert", plugin: plugin("b") }]);
    t.sent.length = 0;
    t.ask("s1", { requestId: "r1" });
    t.ask("s1", { requestId: "r2", catalogId: "c-1", revision: 2 });
    t.ask("s1", { requestId: "r3", catalogId: "c-1", revision: 1 });
    await tick();
    const by = Object.fromEntries(t.sent.map((x) => [x.m.requestId, x.m]));
    assert.equal(by.r1.kind, "snapshot");
    assert.equal(by.r2.kind, "unchanged");
    assert.equal(by.r3.kind, "delta");
    assert.equal(by.r3.fromRevision, 1);
    assert.equal(by.r3.order, "catalog-response");
  } finally { t.cleanup(); }
});

test("照会: 未登録の Server には答えない。catalog-state も受けない", async () => {
  const t = setup({ s1: newCaps }, ["s1"]);
  try {
    t.sent.length = 0;
    t.ask("stranger", { requestId: "r1" });
    t.state("stranger", { protocol: "bantou", callType: "status", order: "catalog-state", catalogId: "c-1", revision: 1, plugins: [] } as any);
    await tick();
    assert.equal(t.sent.length, 0);
    assert.deepEqual(t.svc.statuses().map((s) => s.server), ["s1"]);
    assert.equal(t.svc.statuses()[0].applied, null);
  } finally { t.cleanup(); }
});

test("マスタ保存で、能力の在る Server にだけ通知（旧 Server・未登録には送らない）", async () => {
  const t = setup({ s1: newCaps, old: oldCaps, other: newCaps }, ["s1", "old"]);
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a") }]);
    await tick();
    assert.deepEqual(t.sent.map((x) => x.to), ["s1"]);
    assert.deepEqual({ order: t.sent[0].m.order, catalogId: t.sent[0].m.catalogId, revision: t.sent[0].m.revision }, { order: "catalog-sync", catalogId: "c-1", revision: 1 });
  } finally { t.cleanup(); }
});

test("desktop-updated / center-updated で通知（旧 Server には送らない）", async () => {
  const t = setup({ s1: newCaps, old: oldCaps });
  try {
    t.trigger.emit({ reason: "desktop-updated", appVersion: "1" });
    await tick();
    t.trigger.emit({ reason: "center-updated", appVersion: "2" });
    await tick();
    assert.deepEqual(t.sent.map((x) => x.to), ["s1", "s1"]);
    assert.ok(t.sent.every((x) => x.m.order === "catalog-sync"));
  } finally { t.cleanup(); }
});

test("catalog-state を Server ごとに保存し、適用と準備を分けて返す。通知だけでは適用済みにならない", async () => {
  const t = setup({ s1: newCaps, s2: newCaps });
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a") }]);
    await tick();
    let st = t.svc.statuses();
    assert.deepEqual(st.map((s) => [s.server, s.applied, s.matchesMaster, s.notified?.revision]), [["s1", null, false, 1], ["s2", null, false, 1]]);
    t.state("s1", { protocol: "bantou", callType: "status", order: "catalog-state", catalogId: "c-1", revision: 1, plugins: [{ pluginId: "a", state: "failed", reason: "npm 404" }] } as any);
    t.state("s2", { protocol: "bantou", callType: "status", order: "catalog-state", catalogId: "c-1", revision: 0, plugins: [{ pluginId: "a", state: "preparing" }] } as any);
    st = t.svc.statuses();
    const s1 = st.find((s) => s.server === "s1")!, s2 = st.find((s) => s.server === "s2")!;
    assert.equal(s1.matchesMaster, true);
    assert.deepEqual(s1.plugins, [{ pluginId: "a", state: "failed", reason: "npm 404" }]); // 適用は一致でも、準備は失敗
    assert.equal(s2.matchesMaster, false);
    assert.equal(s2.plugins[0].state, "preparing");
  } finally { t.cleanup(); }
});
