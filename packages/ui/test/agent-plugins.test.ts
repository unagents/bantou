import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as docs from "../api/agent-plugin-docs";
import * as client from "../../center-client/src/agent-plugins";
import { buildSource, emptySourceForm, FORBIDDEN_TEXT, lastCheckLabel, modelsLabel, parseSettingField, settingDraft, settingFields, sourceFields, sourceLabel, stateLabel, versionLabel, type AgentPluginCatalog, type AgentPluginEntry, type AgentPluginSettingField } from "../api/agent-plugin-util";
import type { AgentPluginApi } from "../api/agent-plugins";
import { createAgentPlugins } from "../composables/agentPlugins";

const entry = (o: Partial<AgentPluginEntry> = {}): AgentPluginEntry => ({
  pluginId: "p1", enabled: true, source: { type: "npm", registry: "npmjs", package: "@a/b" }, pluginVersion: "1.0.0", contractVersion: "1",
  execution: { modes: ["worker"], startupTimeoutMs: 1000, settingsSchemaVersion: 1, settings: { n: 3, s: "x", b: false } }, state: "ready", lastError: null,
  models: { models: [{ id: "m1", label: "M1" }, { id: "m2", label: "M2" }], defaultModelId: "m2" },
  settingsSchema: { schemaVersion: 1, fields: [{ key: "n", type: "number", default: 1 }, { key: "s", type: "string", default: "" }, { key: "b", type: "boolean", default: false }, { key: "e", type: "enum", default: "a", values: ["a", "b"] }] },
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
    assert.equal(sourceLabel(m.plugins.value[0]!.source), "npmjs: @a/b");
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

describe("operations", () => {
  test("each calls the api and takes the answer", async () => {
    const { api, calls } = fake();
    const m = createAgentPlugins(api);
    const src = { type: "npm", registry: "npmjs", package: "@a/b" } as const;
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
    assert.equal(await m.add("p", { type: "npm", registry: "npmjs", package: "@a/b" }), false);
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
  test("each kind shows only its fields", () => {
    assert.deepEqual(sourceFields("npmjs"), { host: false, package: true, repo: false, tagPrefix: false });
    assert.equal(sourceFields("gitea-packages").host, true);
    assert.deepEqual(sourceFields("github-release"), { host: false, package: false, repo: true, tagPrefix: true });
    assert.equal(sourceFields("gitea-release").host, true);
  });
  test("builds the contract's source; hidden fields are dropped", () => {
    const f = { ...emptySourceForm(), host: "ignored", package: " @a/b ", repo: "x/y" };
    assert.deepEqual(buildSource(f), { source: { type: "npm", registry: "npmjs", package: "@a/b" } });
    assert.deepEqual(buildSource({ ...f, kind: "gitea-packages", host: "g.example" }), { source: { type: "npm", registry: "gitea-packages", host: "g.example", package: "@a/b" } });
    assert.deepEqual(buildSource({ ...f, kind: "github-release", tagPrefix: "" }), { source: { type: "release", provider: "github", repo: "x/y", tagPrefix: "" } });
    assert.deepEqual(buildSource({ ...f, kind: "gitea-release", host: "g.example" }), { source: { type: "release", provider: "gitea", host: "g.example", repo: "x/y", tagPrefix: "v" } });
  });
  test("malformed input is refused before sending", () => {
    assert.ok("error" in buildSource({ ...emptySourceForm(), package: "plain" }));
    assert.ok("error" in buildSource({ ...emptySourceForm(), kind: "gitea-release", repo: "x/y" }));
    assert.ok("error" in buildSource({ ...emptySourceForm(), kind: "github-release", repo: "https://x/y" }));
  });
});

describe("settings values", () => {
  test("typed by the manifest's field, not the current value", () => {
    const n: AgentPluginSettingField = { key: "n", type: "number", default: 1 };
    assert.deepEqual(parseSettingField(n, "5"), { value: 5 });
    assert.ok("error" in parseSettingField(n, "x"));
    assert.ok("error" in parseSettingField(n, ""));
    assert.deepEqual(parseSettingField({ key: "b", type: "boolean", default: false }, true), { value: true });
    assert.deepEqual(parseSettingField({ key: "s", type: "string", default: "" }, "b"), { value: "b" });
    const e = { key: "e", type: "enum", default: "a", values: ["a", "b"] } satisfies AgentPluginSettingField;
    assert.deepEqual(parseSettingField(e, "b"), { value: "b" });
    assert.ok("error" in parseSettingField(e, "c"));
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

