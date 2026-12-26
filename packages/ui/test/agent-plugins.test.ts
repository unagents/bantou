import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as docs from "../api/agent-plugin-docs";
import * as client from "../../center-client/src/agent-plugins";
import { appliedLabel, matchLabel, notifiedLabel, prepareLabel, type AgentPluginCatalogSync, buildSource, emptySourceForm, FORBIDDEN_TEXT, lastCheckLabel, modelsLabel, registeredModelsLabel, parseSettingField, settingDraft, settingFields, sourceLabel, stateLabel, versionLabel, type AgentPluginCatalog, type AgentPluginEntry, type AgentPluginSettingField } from "../api/agent-plugin-util";
import type { AgentPluginApi } from "../api/agent-plugins";
import { createAgentPlugins } from "../composables/agentPlugins";

const entry = (o: Partial<AgentPluginEntry> = {}): AgentPluginEntry => ({
  pluginId: "p1", enabled: true, source: { type: "https", url: "https://example.test/a/versions.json" }, pluginVersion: "1.0.0", contractVersion: "1",
  execution: { modes: ["worker"], startupTimeoutMs: 1000, settingsSchemaVersion: 1, settings: { n: 3, s: "x", b: false } }, state: "ready", lastError: null,
  models: [{ id: "m1", displayName: "M1" }, { id: "m2", displayName: "M2", default: true }],
  settingsSchema: { n: { type: "number", default: 1 }, s: { type: "string", default: "" }, b: { type: "boolean", default: false }, e: { type: "string" } },
  lastCheckAt: null, updateError: null, ...o,
});
const cat = (...plugins: AgentPluginEntry[]): AgentPluginCatalog => ({ catalogId: "c", revision: 1, plugins });
function fake(over: Partial<AgentPluginApi> = {}) {
  const calls: [string, ...unknown[]][] = [];
  const api: AgentPluginApi = {
    list: async () => cat(entry(), entry({ pluginId: "p2", state: "failed", pluginVersion: null, lastError: "no release", enabled: false })),
    add: async (...a) => (calls.push(["add", ...a]), cat(entry())),
    setEnabled: async (...a) => (calls.push(["setEnabled", ...a]), cat(entry({ enabled: a[1] }))),
    remove: async (...a) => (calls.push(["remove", ...a]), cat()),
    setExecution: async (...a) => (calls.push(["setExecution", ...a]), cat(entry())),
    ...over,
  };
  return { api, calls };
}
const forbidden = Object.assign(new Error("forbidden"), { code: "FORBIDDEN" });

describe("documents", () => {
  test("the same text as center-client's", () => {
    for (const k of Object.keys(docs) as (keyof typeof docs)[]) assert.equal(docs[k], client[k], k);
  });
});

describe("list", () => {
  test("shows id / enabled / source / version / state / failure reason", async () => {
    const m = createAgentPlugins(fake().api);
    await m.load();
    assert.deepEqual(m.plugins.value.map((p) => p.pluginId), ["p1", "p2"]);
    assert.equal(sourceLabel(m.plugins.value[0]!.source), "https://example.test/a/versions.json");
    assert.equal(versionLabel(m.plugins.value[0]!), "1.0.0");
    assert.equal(versionLabel(m.plugins.value[1]!), "未採用");
    assert.equal(versionLabel({ pluginVersion: null, state: "preparing" }), "準備中");
    assert.equal(stateLabel("failed"), "失敗");
    assert.equal(m.plugins.value[1]!.lastError, "no release");
  });
  test("a read error is kept", async () => {
    const m = createAgentPlugins(fake({ list: async () => { throw new Error("down"); } }).api);
    await m.load();
    assert.equal(m.loadError.value, "down");
  });
});

describe("one distribution, two IDs", () => {
  const url = "https://example.test/shared/versions.json";
  const two = () => cat(entry({ pluginId: "alpha", source: { type: "https", url } }), entry({ pluginId: "beta", source: { type: "https", url }, pluginVersion: "2.0.0" }));
  test("both IDs are listed with the same source and each keeps its own row", async () => {
    const m = createAgentPlugins(fake({ list: async () => two() }).api);
    await m.load();
    assert.deepEqual(m.plugins.value.map((p) => p.pluginId), ["alpha", "beta"]);
    assert.deepEqual(m.plugins.value.map((p) => sourceLabel(p.source)), [url, url]);
    assert.deepEqual(m.plugins.value.map((p) => versionLabel(p)), ["1.0.0", "2.0.0"]);
  });
  test("each ID can be picked on its own: the calls carry that ID only", async () => {
    const { api, calls } = fake({ list: async () => two() });
    const m = createAgentPlugins(api);
    await m.load();
    await m.setEnabled("beta", false);
    await m.remove("alpha");
    assert.deepEqual(calls, [["setEnabled", "beta", false], ["remove", "alpha"]]);
  });
});

describe("operations", () => {
  test("each calls the api and takes the answer", async () => {
    const { api, calls } = fake();
    const m = createAgentPlugins(api);
    const src = { type: "https", url: "https://example.test/a/versions.json" } as const;
    assert.ok(await m.add("p1", src));
    assert.ok(await m.setEnabled("p1", false));
    assert.equal(m.plugins.value[0]!.enabled, false);
    const x = entry().execution!;
    assert.ok(await m.setExecution("p1", x));
    assert.ok(await m.remove("p1"));
    assert.deepEqual(m.plugins.value, []);
    assert.deepEqual(calls, [["add", "p1", src], ["setEnabled", "p1", false], ["setExecution", "p1", x], ["remove", "p1"]]);
  });
  test("an API refusal is shown as its reason, and the screen stays writable", async () => {
    const m = createAgentPlugins(fake({ add: async () => { throw new Error("OPERATION_FAILED: package not found"); } }).api);
    assert.equal(await m.add("p", { type: "https", url: "https://example.test/a/versions.json" }), false);
    assert.equal(m.opError.value, "package not found");
    assert.equal(m.readOnly.value, false);
  });
  test("FORBIDDEN makes it read-only with the reason", async () => {
    const m = createAgentPlugins(fake({ remove: async () => { throw forbidden; } }).api);
    assert.equal(await m.remove("p1"), false);
    assert.equal(m.readOnly.value, true);
    assert.equal(m.opError.value, FORBIDDEN_TEXT);
  });
});

describe("permission, judged in advance", () => {
  test("a non-desktop key is read-only from the start, with no write call", async () => {
    const { api, calls } = fake({ clientKind: async () => "mcp" });
    const m = createAgentPlugins(api);
    await m.load();
    assert.equal(m.readOnly.value, true);
    assert.equal(m.plugins.value.length, 2);
    assert.deepEqual(calls, []);
  });
  test("desktop, unknown, or an unreadable kind stays writable", async () => {
    for (const clientKind of [async () => "desktop", async () => null, async () => { throw new Error("old center"); }]) {
      const m = createAgentPlugins(fake({ clientKind }).api);
      await m.load();
      assert.equal(m.readOnly.value, false);
    }
  });
});

describe("add form", () => {
  test("one HTTPS version-list URL, public and private alike", () => {
    assert.deepEqual(buildSource({ url: " https://example.test/a/versions.json " }), { source: { type: "https", url: "https://example.test/a/versions.json" } });
  });
  test("malformed input and anything that could carry a secret is refused before sending", () => {
    for (const url of ["", "plain", "http://x.example/v.json", "https://u:p@x.example/v.json", "https://x.example/v.json?token=a", "https://x.example/v.json#f", "https://x.example/v.json?", "https://x.example/v.json#"]) assert.ok("error" in buildSource({ url }), url);
  });
});

describe("settings values", () => {
  test("typed by the manifest's field, not the current value", () => {
    const n: AgentPluginSettingField = { key: "n", type: "number", default: 1 };
    assert.deepEqual(parseSettingField(n, "5"), { value: 5 });
    assert.ok("error" in parseSettingField(n, "x"));
    assert.deepEqual(parseSettingField(n, ""), { skip: true }); // required でなければ空は未設定
    assert.ok("error" in parseSettingField({ ...n, required: true }, ""));
    assert.deepEqual(parseSettingField({ key: "b", type: "boolean", default: false }, true), { value: true });
    assert.deepEqual(parseSettingField({ key: "s", type: "string", default: "" }, "b"), { value: "b" });
    assert.deepEqual(parseSettingField({ key: "e", type: "string" }, ""), { skip: true });
    const sel: AgentPluginSettingField = { key: "m", type: "number", default: 1, values: [1, 2] };
    assert.deepEqual(parseSettingField(sel, "2"), { value: 2 });
    assert.ok("error" in parseSettingField(sel, "3"));
  });
  test("a field absent from the current settings starts at its default", () => {
    assert.equal(settingDraft({ key: "n", type: "number", default: 7 }, {}), "7");
    assert.equal(settingDraft({ key: "n", type: "number", default: 7 }, { n: 2 }), "2");
  });
  test("fields come from the schema; without it the reason is shown", () => {
    const r = settingFields(entry());
    assert.ok("fields" in r && r.fields.length === 4);
    const x = settingFields(entry({ settingsSchema: null }));
    assert.ok("reason" in x && /manifest/.test(x.reason));
  });
});

describe("row details", () => {
  test("models mark the default; null before adoption", () => {
    assert.equal(modelsLabel(entry().models), "M1, M2（既定）");
    assert.equal(modelsLabel(null), null);
  });
  test("last check time and update error", () => {
    assert.equal(lastCheckLabel(null), null);
    const d = new Date(2026, 0, 2, 3, 4).getTime();
    assert.equal(lastCheckLabel(d), "2026-01-02 03:04");
  });
});


describe("registered agents (Kuroco)", () => {
  test("loads next to the catalog; null, a read failure or an older center leaves it null without a screen error", async () => {
    const agents = [{ agentName: "alpha", models: [{ id: "s", label: "small" }, { id: "l", label: "large" }], defaultModelId: "s" }];
    const m = createAgentPlugins(fake({ listRegisteredAgents: async () => agents }).api);
    await m.load();
    assert.deepEqual(JSON.parse(JSON.stringify(m.registeredAgents.value)), agents);
    assert.equal(registeredModelsLabel(m.registeredAgents.value![0]!), "small（既定）, large");
    assert.equal(registeredModelsLabel({ agentName: "x", models: [], defaultModelId: null }), null);
    const overs: Partial<AgentPluginApi>[] = [{ listRegisteredAgents: async () => null }, { listRegisteredAgents: async () => { throw new Error("no field"); } }, {}];
    for (const over of overs) {
      const x = createAgentPlugins(fake(over).api);
      await x.load();
      assert.equal(x.registeredAgents.value, null);
      assert.equal(x.loadError.value, null);
      assert.equal(x.plugins.value.length, 2);
    }
  });
});

describe("per-server sync status (#84)", () => {
  const sync = (o: Partial<AgentPluginCatalogSync> = {}): AgentPluginCatalogSync => ({ server: "srv1", applied: { catalogId: "c", revision: 4 }, matchesMaster: false, notified: { catalogId: "c", revision: 5 }, plugins: [{ pluginId: "p1", pluginVersion: "1.0.0", state: "ready", reason: null }, { pluginId: "p2", pluginVersion: null, state: "preparing", reason: null }, { pluginId: "p3", pluginVersion: null, state: "failed", reason: "hash mismatch" }], ...o });
  test("loads next to the catalog; a read failure or an older center leaves it empty", async () => {
    const m = createAgentPlugins(fake({ listSync: async () => [sync()] }).api);
    await m.load();
    assert.deepEqual(m.syncs.value.map((s) => s.server), ["srv1"]);
    assert.deepEqual(m.syncs.value[0]!.plugins.map((p) => p.state), ["ready", "preparing", "failed"]);
    const bad = createAgentPlugins(fake({ listSync: async () => { throw new Error("no field"); } }).api);
    await bad.load();
    assert.deepEqual(bad.syncs.value, []);
    assert.equal(bad.loadError.value, null);
    const none = createAgentPlugins(fake().api);
    await none.load();
    assert.deepEqual(none.syncs.value, []);
  });
  test("labels: applied rev, master match, notified is not applied, preparation", () => {
    assert.equal(appliedLabel(sync()), "適用 rev 4");
    assert.equal(appliedLabel(sync({ applied: null })), "未適用");
    assert.equal(matchLabel(sync()), "マスタと不一致");
    assert.equal(matchLabel(sync({ matchesMaster: true })), "マスタと一致");
    assert.equal(matchLabel(sync({ applied: null })), "マスタ未適用");
    assert.equal(notifiedLabel(sync()), "通知済み rev 5（未適用）");
    assert.equal(notifiedLabel(sync({ notified: null })), null);
    assert.deepEqual((["ready", "preparing", "failed"] as const).map(prepareLabel), ["準備済み", "準備中", "準備失敗"]);
  });
});
