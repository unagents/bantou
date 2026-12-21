// 2.5.0 で足した項目の、protocol.json（定義）と guard の判定のずれを見る。同じ例の表を両方に通す。
// protocol.json だけ・上限の定数だけを変えると、ここが落ちる（hash の test は、hash を書き直すと通ってしまう）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyLaunch, isWorkerCapabilities } from "../dist/index.js";

const { messages } = JSON.parse(readFileSync(new URL("../messenger/protocol.json", import.meta.url), "utf8"));

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const TYPES = { object: isObj, array: Array.isArray, string: (v) => typeof v === "string", integer: Number.isInteger };
const len = (s) => [...s].length; // JSON Schema の長さは code point の数
/** 定義で使っている語だけの JSON Schema の検査。知らない語は投げる（黙って見落とさない）。 */
const KEYWORDS = {
  description: () => true,
  type: (s, v) => (Array.isArray(s) ? s : [s]).some((t) => { if (!TYPES[t]) throw new Error(`知らない type: ${t}`); return TYPES[t](v); }),
  const: (s, v) => v === s,
  enum: (s, v) => s.includes(v),
  required: (s, v) => !isObj(v) || s.every((k) => Object.hasOwn(v, k)),
  properties: (s, v) => !isObj(v) || Object.entries(s).every(([k, sub]) => !Object.hasOwn(v, k) || valid(sub, v[k])),
  additionalProperties: (s, v, all) => { if (typeof s !== "boolean") throw new Error("additionalProperties は真偽値だけ"); return s || !isObj(v) || Object.keys(v).every((k) => Object.hasOwn(all.properties ?? {}, k)); },
  maxProperties: (s, v) => !isObj(v) || Object.keys(v).length <= s,
  items: (s, v) => !Array.isArray(v) || v.every((x) => valid(s, x)),
  minItems: (s, v) => !Array.isArray(v) || v.length >= s,
  maxItems: (s, v) => !Array.isArray(v) || v.length <= s,
  pattern: (s, v) => typeof v !== "string" || new RegExp(s).test(v),
  minLength: (s, v) => typeof v !== "string" || len(v) >= s,
  maxLength: (s, v) => typeof v !== "string" || len(v) <= s,
  minimum: (s, v) => typeof v !== "number" || v >= s,
  maximum: (s, v) => typeof v !== "number" || v <= s,
};
function valid(schema, v) {
  return Object.entries(schema).map(([k, s]) => { if (!Object.hasOwn(KEYWORDS, k)) throw new Error(`知らない語: ${k}`); return KEYWORDS[k](s, v, schema); }).every(Boolean);
}

const x = (n) => "a".repeat(n);
const sel = { version: 1, pluginId: "codex", modelId: "gpt-5.4" };
const launch = (agentSelection, more = {}) => ({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap", prompt: "p", ws: "ws://x", agentSelection, ...more });

test("agentSelection: protocol.json と guard の判定が同じ（上限は、ちょうどが通り、1 つ超えが落ちる）", () => {
  const rows = [
    ["普通", sel, true], ["agentOptions 空", { ...sel, agentOptions: {} }, true],
    ["pluginId 1", { ...sel, pluginId: "a" }, true], ["pluginId 64", { ...sel, pluginId: x(64) }, true], ["pluginId 65", { ...sel, pluginId: x(65) }, false], ["pluginId 0", { ...sel, pluginId: "" }, false],
    ["modelId 1", { ...sel, modelId: "a" }, true], ["modelId 200", { ...sel, modelId: x(200) }, true], ["modelId 201", { ...sel, modelId: x(201) }, false], ["modelId 0", { ...sel, modelId: "" }, false],
    ["modelId の記号", { ...sel, modelId: "opus[1m]._-" }, true], ["modelId が - 始まり", { ...sel, modelId: "-x" }, false], ["modelId に :", { ...sel, modelId: "a:b" }, false], ["modelId の末尾が改行", { ...sel, modelId: "a\n" }, false],
    ["pluginId が大文字", { ...sel, pluginId: "Codex" }, false], ["pluginId が数字始まり", { ...sel, pluginId: "1a" }, false], ["pluginId の末尾が改行", { ...sel, pluginId: "a\n" }, false], ["pluginId が全角", { ...sel, pluginId: "ａ" }, false],
    ["知らない key", { ...sel, env: {} }, false], ["agentOptions に中身", { ...sel, agentOptions: { a: 1 } }, false], ["agentOptions が配列", { ...sel, agentOptions: [] }, false], ["agentOptions が null", { ...sel, agentOptions: null }, false],
    ["version 3", { ...sel, version: 3 }, false], ["version が文字列", { ...sel, version: "1" }, false], ["version 無し", { pluginId: "a", modelId: "a" }, false],
    ["pluginId 無し", { version: 1, modelId: "a" }, false], ["modelId 無し", { version: 1, pluginId: "a" }, false], ["id が数値", { ...sel, modelId: 1 }, false],
    ["null", null, false], ["配列", [], false], ["文字列", "codex", false], ["空", {}, false],
  ];
  for (const [name, v, want] of rows) {
    const m = launch(v);
    assert.equal(classifyLaunch(m).kind === "launch", want, `guard: ${name}`);
    assert.equal(valid(messages.launch, m), want, `protocol.json: ${name}`);
  }
});

const agent = (more = {}) => ({ pluginId: "codex", models: [{ modelId: "m", label: "l" }], ...more });
const model = (more = {}) => agent({ models: [{ modelId: "m", label: "l", ...more }] });
const of = (...agents) => ({ launchSchemaVersion: 1, agents });
const nAgents = (n) => of(...Array.from({ length: n }, (_, i) => agent({ pluginId: `p${i}` })));
const nModels = (n) => of(agent({ models: Array.from({ length: n }, (_, i) => ({ modelId: `m${i}`, label: "l" })) }));
const info = (workerCapabilities) => ({ protocol: "bantou", callType: "status", order: "server-info", version: "0.12.0", workerCapabilities });

test("workerCapabilities: protocol.json と guard の判定が同じ（上限は、ちょうどが通り、1 つ超えが落ちる。知らない key は通る）", () => {
  const rows = [
    ["agents 0", of(), true], ["agents 16", nAgents(16), true], ["agents 17", nAgents(17), false],
    ["models 0", nModels(0), true], ["models 200", nModels(200), true], ["models 201", nModels(201), false],
    ["label 0", of(model({ label: "" })), false], ["label 1", of(model({ label: "a" })), true], ["label 200", of(model({ label: x(200) })), true], ["label 201", of(model({ label: x(201) })), false],
    ["pluginId 64", of(agent({ pluginId: x(64) })), true], ["pluginId 65", of(agent({ pluginId: x(65) })), false], ["pluginId 0", of(agent({ pluginId: "" })), false],
    ["modelId 200", of(model({ modelId: x(200) })), true], ["modelId 201", of(model({ modelId: x(201) })), false], ["modelId 0", of(model({ modelId: "" })), false],
    ["既定が在る", of(agent({ defaultModelId: "m" })), true], ["既定が null", of(agent({ defaultModelId: null })), false],
    ["知らない key: top", { ...of(agent()), updatedAt: 1 }, true], ["知らない key: agent", of(agent({ label: "Codex" })), true], ["知らない key: model", of(model({ description: "x" })), true],
    ["pluginId が大文字", of(agent({ pluginId: "Codex" })), false], ["modelId が - 始まり", of(model({ modelId: "-m" })), false], ["label が数値", of(model({ label: 1 })), false],
    ["models 無し", of({ pluginId: "codex" }), false], ["label 無し", of(agent({ models: [{ modelId: "m" }] })), false], ["modelId 無し", of(agent({ models: [{ label: "l" }] })), false], ["pluginId 無し", of({ models: [] }), false],
    ["agents 無し", { launchSchemaVersion: 1 }, false], ["agents が object", { launchSchemaVersion: 1, agents: {} }, false], ["agent が null", of(null), false], ["model が文字列", of(agent({ models: ["m"] })), false],
    ["launchSchemaVersion 2", { ...of(), launchSchemaVersion: 2 }, false], ["launchSchemaVersion 無し", { agents: [] }, false], ["null", null, false], ["配列", [], false], ["文字列", "x", false],
  ];
  for (const [name, v, want] of rows) {
    assert.equal(isWorkerCapabilities(v), want, `guard: ${name}`);
    assert.equal(valid(messages["server-info_reply"], info(v)), want, `protocol.json: ${name}`);
  }
});

test("protocol.json の形だけでは言えず、guard だけが断る物（説明の文に在る決まり）はこれで全部", () => {
  const launches = [["model との併用", launch(sel, { model: "sonnet" })], ["workerArgs との併用", launch(sel, { workerArgs: [] })]];
  for (const [name, m] of launches) {
    assert.equal(classifyLaunch(m).reason, "legacy-conflict", name);
    assert.equal(valid(messages.launch, m), true, name);
  }
  const caps = [
    ["既定が models に無い", of(agent({ defaultModelId: "zz" }))], ["pluginId の重複", of(agent(), agent())],
    ["modelId の重複", of(agent({ models: [{ modelId: "m", label: "a" }, { modelId: "m", label: "b" }] }))], ["label に NUL", of(model({ label: "a\0" }))],
  ];
  for (const [name, v] of caps) {
    assert.equal(isWorkerCapabilities(v), false, name);
    assert.equal(valid(messages["server-info_reply"], info(v)), true, name);
  }
});

test("検査の道具: 定義の語を全部知っていて、知らない語は投げる", () => {
  for (const s of Object.values(messages)) assert.doesNotThrow(() => valid(s, {}));
  assert.throws(() => valid({ oneOf: [] }, {}), /知らない語/);
});
