import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCatalogSync } from "../src/catalog-sync.ts";
import { createCatalogSyncTrigger } from "../src/catalog-sync-check.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import type { CatalogState } from "@agent-hand/bantou-protocol";

const plugin = (id: string) => ({ pluginId: id, enabled: true, source: { type: "https", url: "https://example.test/zeta/versions.json" }, pluginVersion: "1.0.0", artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc" }, artifactId: "plugin-1.2.3-linux-x64.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} } });
const tick = () => new Promise((r) => setTimeout(r, 20));

function setup(caps: Record<string, unknown>, registered = Object.keys(caps), extra: { failSend?: () => boolean; retryBaseMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "csync-"));
  const store = openPluginCatalogStore({ file: join(dir, "c.json"), newCatalogId: () => "c-1" });
  const sent: Array<{ to: string; m: any }> = [];
  let handler: any;
  const link = {
    sendCatalog: async (to: string, m: unknown) => { if (extra.failSend?.()) throw new Error("send failed"); sent.push({ to, m }); },
    onCatalogMessage: (fn: unknown) => { handler = fn; },
    listCapabilities: async () => ({ brokerError: null, servers: Object.entries(caps).map(([name, c]) => ({ name, connected: true, state: "known", version: "1", capabilities: c })) }),
  } as any;
  const trigger = createCatalogSyncTrigger();
  const svc = createCatalogSync({ store, link, trigger, registered: () => registered, retryBaseMs: extra.retryBaseMs ?? 5 });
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

import { readFileSync, writeFileSync } from "node:fs";
import { registeredServers } from "../src/catalog-sync.ts";

test("registeredServers: 控え・config の servers・session の settings.servers の和集合", () => {
  assert.deepEqual(
    registeredServers({ remotes: ["a"], config: [{ name: "c1", peer: "p1" }, { name: "a" }], sessions: [["s1", "a"], undefined, []] }).sort(),
    ["a", "c1", "p1", "s1"],
  );
});

test("設定にだけ載る Server にも通知し照会に答える。登録外には答えない", async () => {
  const reg = registeredServers({ remotes: [], config: [], sessions: [["only-in-settings"]] });
  const t = setup({ "only-in-settings": newCaps, stranger: newCaps }, reg);
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a") }]);
    await tick();
    assert.deepEqual(t.sent.map((x) => x.to), ["only-in-settings"]);
    t.sent.length = 0;
    t.ask("only-in-settings", { requestId: "r1" });
    t.ask("stranger", { requestId: "r2" });
    await tick();
    assert.deepEqual(t.sent.map((x) => x.to), ["only-in-settings"]);
  } finally { t.cleanup(); }
});

function withFile() {
  const dir = mkdtempSync(join(tmpdir(), "csync-st-"));
  const store = openPluginCatalogStore({ file: join(dir, "c.json"), newCatalogId: () => "c-1" });
  const stateFile = join(dir, "catalog-state.json");
  const mk = (logs: string[] = []) => {
    let handler: any;
    const link = { sendCatalog: async () => {}, onCatalogMessage: (fn: unknown) => { handler = fn; }, listCapabilities: async () => ({ brokerError: null, servers: [] }) } as any;
    const svc = createCatalogSync({ store, link, registered: () => ["s1"], stateFile, log: (m) => logs.push(m) });
    return { svc, state: (s: object) => handler("s1", { kind: "state", state: s }) };
  };
  return { dir, store, stateFile, mk, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const st1 = (revision: number) => ({ protocol: "bantou", callType: "status", order: "catalog-state", catalogId: "c-1", revision, plugins: [{ pluginId: "a", state: "failed", reason: "x" }] });

test("catalog-state を保存し、再起動の後に読み直す。マスタと違う rev は一致しない", async () => {
  const f = withFile();
  try {
    await f.store.mutate([{ op: "upsert", plugin: plugin("a") }]);
    const a = f.mk();
    a.state(st1(1));
    a.svc.close();
    const b = f.mk();
    let s = b.svc.statuses()[0];
    assert.deepEqual([s.applied, s.matchesMaster, s.plugins[0].state], [{ catalogId: "c-1", revision: 1 }, true, "failed"]);
    b.svc.close();
    await f.store.mutate([{ op: "upsert", plugin: plugin("b") }]); // マスタが rev 2 へ
    const c = f.mk();
    s = c.svc.statuses()[0];
    assert.deepEqual([s.applied?.revision, s.matchesMaster], [1, false]);
    c.svc.close();
  } finally { f.cleanup(); }
});

test("壊れた保存 file は上書きしない", () => {
  const f = withFile();
  try {
    writeFileSync(f.stateFile, "{broken");
    const logs: string[] = [];
    const a = f.mk(logs);
    a.state(st1(1));
    assert.equal(readFileSync(f.stateFile, "utf8"), "{broken");
    assert.ok(logs.some((l) => l.includes("上書きしない")));
    assert.equal(a.svc.statuses()[0].applied?.revision, 1); // 手元には持つ
    a.svc.close();
  } finally { f.cleanup(); }
});

test("照会の答えは問い合わせた peer（peerId）に返す", async () => {
  const dir = mkdtempSync(join(tmpdir(), "csync-pid-"));
  try {
    const store = openPluginCatalogStore({ file: join(dir, "c.json"), newCatalogId: () => "c-1" });
    const calls: any[] = [];
    let handler: any;
    const link = { sendCatalog: async (...a: unknown[]) => { calls.push(a); }, onCatalogMessage: (fn: unknown) => { handler = fn; }, listCapabilities: async () => ({ brokerError: null, servers: [{ name: "s1", connected: true, state: "known", version: "1", capabilities: { launchSchemaVersion: 1, agents: [], catalogSync: { version: 1 } } }] }) } as any;
    const svc = createCatalogSync({ store, link, registered: () => ["s1"] });
    handler("s1", { kind: "query", query: { protocol: "bantou", callType: "status", order: "catalog-query", requestId: "r1" } }, "peer-7");
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2], "peer-7");
    svc.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("読み直した file の登録外の server の state は捨てる", async () => {
  const f = withFile();
  try {
    writeFileSync(f.stateFile, JSON.stringify({ version: 1, states: { s1: { ...st1(1) }, stranger: { ...st1(1) } } }));
    const logs: string[] = [];
    const svc = createCatalogSync({ store: f.store, link: { sendCatalog: async () => {}, onCatalogMessage: () => {}, listCapabilities: async () => ({ brokerError: null, servers: [] }) } as any, registered: () => ["s1"], stateFile: f.stateFile, log: (m) => logs.push(m) });
    assert.deepEqual(svc.statuses().map((s) => s.server), ["s1"]);
    assert.notEqual(svc.statuses()[0].applied, null);
    assert.ok(logs.some((l) => l.includes("stranger")));
    svc.close();
  } finally { f.cleanup(); }
});

test("登録から外れた server の state は、実行中も保存 file からも消える", () => {
  const f = withFile();
  try {
    let regs = ["s1", "s2"];
    let handler: any;
    const link = { sendCatalog: async () => {}, onCatalogMessage: (fn: unknown) => { handler = fn; }, listCapabilities: async () => ({ brokerError: null, servers: [] }) } as any;
    const svc = createCatalogSync({ store: f.store, link, registered: () => regs, stateFile: f.stateFile });
    handler("s1", { kind: "state", state: st1(1) });
    handler("s2", { kind: "state", state: st1(1) });
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(f.stateFile, "utf8")).states).sort(), ["s1", "s2"]);
    regs = ["s1"];
    assert.deepEqual(svc.statuses().map((s) => s.server), ["s1"]);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(f.stateFile, "utf8")).states), ["s1"]);
    regs = ["s1", "s2"]; // 再登録しても古い state は戻らない
    assert.equal(svc.statuses().find((s) => s.server === "s2")?.applied, null);
    svc.close();
  } finally { f.cleanup(); }
});

test("照会の答え: snapshot と delta は schemaVersion を載せ、unchanged は載せない", async () => {
  const t = setup({ s1: newCaps });
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a-one") }]);
    await t.store.mutate([{ op: "upsert", plugin: plugin("b-two") }]);
    t.sent.length = 0;
    t.ask("s1", { requestId: "r1" });
    t.ask("s1", { requestId: "r2", catalogId: "c-1", revision: 2 });
    t.ask("s1", { requestId: "r3", catalogId: "c-1", revision: 1 });
    await tick();
    const by = Object.fromEntries(t.sent.map((x) => [x.m.requestId, x.m]));
    assert.equal(by.r1.schemaVersion, 1);
    assert.equal(by.r3.schemaVersion, 1);
    assert.equal("schemaVersion" in by.r2, false);
  } finally { t.cleanup(); }
});

test("照会: catalogSync の能力が無い旧 Server には答えない", async () => {
  const t = setup({ old: oldCaps });
  try {
    t.sent.length = 0;
    t.ask("old", { requestId: "r1" });
    await tick();
    assert.equal(t.sent.length, 0);
  } finally { t.cleanup(); }
});

test("通知の失敗はバックオフで再試行し、成功したら止まる", async () => {
  let fails = 2;
  const t = setup({ s1: newCaps }, ["s1"], { failSend: () => fails-- > 0 });
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a-one") }]);
    await new Promise((r) => setTimeout(r, 120));
    const syncs = t.sent.filter((x) => x.m.order === "catalog-sync");
    assert.equal(syncs.length, 1);
    assert.equal(syncs[0].m.revision, 1);
    assert.equal(t.svc.statuses()[0].notified?.revision, 1);
  } finally { t.cleanup(); }
});

test("通知のきっかけ 2 つ（Desktop の更新・Center の更新）でも送る", async () => {
  const t = setup({ s1: newCaps });
  try {
    await t.store.mutate([{ op: "upsert", plugin: plugin("a-one") }]);
    await tick();
    t.sent.length = 0;
    t.trigger.emit({ reason: "desktop-updated", appVersion: "2" });
    await tick();
    t.trigger.emit({ reason: "center-updated", appVersion: "2", previousVersion: "1" });
    await tick();
    assert.equal(t.sent.filter((x) => x.m.order === "catalog-sync").length, 2);
  } finally { t.cleanup(); }
});
