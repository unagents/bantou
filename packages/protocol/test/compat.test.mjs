// 版の違う組の互換（設計 docs/design/protocol-center-endpoint.md の 3.2）。
// 「旧い server」は 2.0.0 の時点の build（test/fixtures/v2.0.0/。origin/develop cb09a78 の dist をそのまま置いた物）で読む。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as now from "../dist/index.js";
import * as old from "./fixtures/v2.0.0/guards.js";
import { MESSENGER_PROTOCOL as OLD_PROTOCOL } from "./fixtures/v2.0.0/server.js";
import * as old21 from "./fixtures/v2.1.0/guards.js";
import { MESSENGER_PROTOCOL as OLD21_PROTOCOL } from "./fixtures/v2.1.0/server.js";
import * as old22 from "./fixtures/v2.2.0/guards.js";
import { MESSENGER_PROTOCOL as OLD22_PROTOCOL } from "./fixtures/v2.2.0/server.js";

const center = { hosts: ["192.168.1.200", "100.64.0.1"], port: 7910, token: "derived" };
const ws = now.centerWsUrl(center, center.hosts[0]);
const base = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "pm1-cap", prompt: "do it", ws };
const newLaunch = { ...base, center, schema: { type: "http", url: "http://192.168.1.200:7910/mcp/schemas", headers: { Authorization: "Bearer x" } } };

test("fixture は 2.0.0 の定義そのもの（hash が versions.json の 2.0.0 と一致する）", () => {
  const dir = new URL("./fixtures/v2.0.0/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("protocol.json", dir), "utf8"));
  const doc = readFileSync(new URL("PROTOCOL.md", dir), "utf8");
  const canonical = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`);
  const hash = createHash("sha256").update(canonical({ manifest, doc })).digest("hex");
  const versions = JSON.parse(readFileSync(new URL("../messenger/versions.json", import.meta.url), "utf8"));
  assert.equal(OLD_PROTOCOL.version, "2.0.0");
  assert.equal(hash, versions["2.0.0"]);
});

test("旧い server（2.0.0）× 新しい center（2.1.0）: center 入りの launch を launch として読み、ws 1 個で動く。center-info は知らない形として無視する", () => {
  const got = old.parseServerMessage(JSON.stringify(newLaunch));
  assert.ok(got && old.isLaunchMessage(got), "2.0.0 の server は center 入りの launch を launch と見なす");
  assert.equal(got.ws, ws, "2.0.0 の server が使うのは ws 1 個");
  // 2.0.0 の定義の必須項目が全部在る（ws を含む）
  const manifest = JSON.parse(readFileSync(new URL("./fixtures/v2.0.0/protocol.json", import.meta.url), "utf8"));
  for (const k of manifest.messages.launch.required) assert.ok(k in newLaunch, k);
  // center-info（知らせ）: 2.0.0 の server は message と見なさない（log 1 行で捨てる）
  const info = { protocol: "bantou", callType: "status", order: "center-info", center };
  assert.equal(old.parseServerMessage(JSON.stringify(info)), undefined);
  assert.equal(old.isBantouMessage(info), false);
  // 残りの message は 2.0.0 と同じ形のまま
  for (const m of [
    { protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "pm1-cap" },
    { protocol: "bantou", callType: "reply", order: "answer", "session-id": "s", content: "a" },
    { protocol: "bantou", callType: "reply", order: "approve", "session-id": "s" },
    { protocol: "bantou", callType: "reply", order: "reject", "session-id": "s" },
    { protocol: "bantou", callType: "status", order: "server-info" },
  ]) {
    assert.ok(old.isServerMessage(m) && now.isServerMessage(m), m.order);
  }
});

test("新しい server（2.1.0）× 旧い center（2.0.0）: center の無い launch を launch として読む（ws だけで動く）。旧い center は聞き直しを server-info の答えと取り違えない", () => {
  const got = now.parseServerMessage(JSON.stringify(base));
  assert.ok(got && now.isLaunchMessage(got));
  assert.equal(got.center, undefined);
  assert.equal(got.ws, ws);
  // 2.0.0 の center が読むのは server-info の答えだけ。center-info の聞き直しは答えではない
  const ask = { protocol: "bantou", callType: "status", order: "center-info" };
  assert.equal(old.parseServerInfoReply(JSON.stringify(ask)), undefined);
  // server-info の答えは両方の版で同じ
  const reply = { protocol: "bantou", callType: "status", order: "server-info", version: "0.7.0" };
  assert.ok(old.parseServerInfoReply(JSON.stringify(reply)) && now.parseServerInfoReply(JSON.stringify(reply)));
});

test("版の互換の判定: 2.0.0 と 2.1.0 は isProtocolCompatible では別（minor が違う）。判定を使う所は無く、形の互換は上の test が持つ", () => {
  assert.equal(now.isProtocolCompatible("2.0.0", "2.1.0"), false);
});

// 2.1.0 → 2.2.0（schema の token を無くす。利用者の決定 D8）。「旧い server」は 2.1.0 の時点の build（test/fixtures/v2.1.0/。48f04cb の dist をそのまま置いた物）で読む。
// 版の照合で送る・送らないを決める仕組みは作らない（利用者の決定）。下の 1 つ目は、新しい center と旧い server の組で起きる事の記録。
const schemaNoAuth = { type: "http", url: "http://192.168.1.200:7910/mcp/schemas" };
const schemaWithAuth = { ...schemaNoAuth, headers: { Authorization: "Bearer x" } };

test("fixture は 2.1.0 の定義そのもの（hash が versions.json の 2.1.0 と一致する）", () => {
  const dir = new URL("./fixtures/v2.1.0/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("protocol.json", dir), "utf8"));
  const doc = readFileSync(new URL("PROTOCOL.md", dir), "utf8");
  const canonical = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`);
  const hash = createHash("sha256").update(canonical({ manifest, doc })).digest("hex");
  const versions = JSON.parse(readFileSync(new URL("../messenger/versions.json", import.meta.url), "utf8"));
  assert.equal(OLD21_PROTOCOL.version, "2.1.0");
  assert.equal(hash, versions["2.1.0"]);
});

test("旧い server（2.1.0）× 新しい center（2.2.0）: Authorization の無い schema 入りの launch は launch と見なされず捨てられる（起きる事の記録）", () => {
  const launch = { ...base, center, schema: schemaNoAuth };
  assert.equal(old21.isLaunchMessage(launch), false, "2.1.0 の server は headers.Authorization の無い schema の launch を launch と見なさない");
  assert.equal(old21.parseServerMessage(JSON.stringify(launch)), undefined, "2.1.0 の server は message として読まない（捨てる）");
  // 2.1.0 の定義でも、schema が無ければ launch（新しい center が schema を載せない時は通る）
  const { schema: _drop, ...noSchema } = launch;
  assert.ok(old21.isLaunchMessage(noSchema));
  // 新しい server は同じ launch を launch として読み、schema をそのまま持つ
  const got = now.parseServerMessage(JSON.stringify(launch));
  assert.ok(got && now.isLaunchMessage(got));
  assert.deepEqual(got.schema, schemaNoAuth);
});

test("新しい server（2.2.0）× 旧い center（2.1.0）: Authorization つきの schema 入りの launch を launch として読み、schema をそのまま持つ", () => {
  const launch = { ...base, center, schema: schemaWithAuth };
  assert.ok(old21.isLaunchMessage(launch), "2.1.0 の center が作る形（2.1.0 の定義で launch）");
  const got = now.parseServerMessage(JSON.stringify(launch));
  assert.ok(got && now.isLaunchMessage(got));
  assert.deepEqual(got.schema, schemaWithAuth);
  // schema 以外の message は 2.1.0 と同じ形のまま
  for (const m of [
    { protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "pm1-cap" },
    { protocol: "bantou", callType: "reply", order: "answer", "session-id": "s", content: "a" },
    { protocol: "bantou", callType: "reply", order: "approve", "session-id": "s" },
    { protocol: "bantou", callType: "reply", order: "reject", "session-id": "s" },
    { protocol: "bantou", callType: "status", order: "server-info" },
    { protocol: "bantou", callType: "status", order: "center-info", center },
    { protocol: "bantou", callType: "status", order: "center-info" },
  ]) {
    assert.equal(Boolean(old21.parseServerMessage(JSON.stringify(m))), Boolean(now.parseServerMessage(JSON.stringify(m))), m.order);
  }
});

test("版: 2.1.0 と 2.2.0 は isProtocolCompatible では別（minor が違う）。判定を使う所は無い", () => {
  assert.equal(now.isProtocolCompatible("2.1.0", "2.2.0"), false);
});

// 2.2.0 → 2.3.0（launch の workerArgs。利用者の決定 D60）。「旧い server」は 2.2.0 の時点の build（test/fixtures/v2.2.0/。origin/develop 3ca7580 の dist をそのまま置いた物）で読む。
const schema22 = { type: "http", url: "http://192.0.2.10:7910/mcp/schemas" };
const workerArgs = ["--settings", '{"a":1}', "--verbose"];

test("fixture は 2.2.0 の定義そのもの（hash が versions.json の 2.2.0 と一致する）", () => {
  const dir = new URL("./fixtures/v2.2.0/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("protocol.json", dir), "utf8"));
  const doc = readFileSync(new URL("PROTOCOL.md", dir), "utf8");
  const canonical = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`);
  const hash = createHash("sha256").update(canonical({ manifest, doc })).digest("hex");
  const versions = JSON.parse(readFileSync(new URL("../messenger/versions.json", import.meta.url), "utf8"));
  assert.equal(OLD22_PROTOCOL.version, "2.2.0");
  assert.equal(hash, versions["2.2.0"]);
});

test("旧い server（2.2.0）× 新しい center（2.3.0）: workerArgs 入りの launch を launch として読む（workerArgs は使わずに捨てる）", () => {
  const launch = { ...base, center, schema: schema22, workerArgs };
  const got = old22.parseServerMessage(JSON.stringify(launch));
  assert.ok(got && old22.isLaunchMessage(got), "2.2.0 の server は workerArgs 入りの launch を launch と見なす（additionalProperties: true）");
  // 2.2.0 の定義の必須項目が全部在る
  const manifest = JSON.parse(readFileSync(new URL("./fixtures/v2.2.0/protocol.json", import.meta.url), "utf8"));
  for (const k of manifest.messages.launch.required) assert.ok(k in launch, k);
  assert.equal(manifest.messages.launch.properties.workerArgs, undefined, "2.2.0 の定義は workerArgs を知らない");
});

test("新しい server（2.3.0）× 旧い center（2.2.0）: workerArgs の無い launch を launch として読み、workerArgs は無いまま。ほかの message も同じ形", () => {
  const launch = { ...base, center, schema: schema22 };
  assert.ok(old22.isLaunchMessage(launch));
  const got = now.parseServerMessage(JSON.stringify(launch));
  assert.ok(got && now.isLaunchMessage(got));
  assert.equal(got.workerArgs, undefined);
  for (const m of [
    { protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "pm1-cap" },
    { protocol: "bantou", callType: "reply", order: "answer", "session-id": "s", content: "a" },
    { protocol: "bantou", callType: "reply", order: "approve", "session-id": "s" },
    { protocol: "bantou", callType: "reply", order: "reject", "session-id": "s" },
    { protocol: "bantou", callType: "status", order: "server-info" },
    { protocol: "bantou", callType: "status", order: "center-info", center },
    { protocol: "bantou", callType: "status", order: "center-info" },
  ]) {
    assert.equal(Boolean(old22.parseServerMessage(JSON.stringify(m))), Boolean(now.parseServerMessage(JSON.stringify(m))), m.order);
  }
});

test("版: 2.2.0 と 2.3.0 は isProtocolCompatible では別（minor が違う）。判定を使う所は無い", () => {
  assert.equal(now.isProtocolCompatible("2.2.0", "2.3.0"), false);
});

test("版: 今は 2.6.1（2.6.0 とは patch の差で互換）。2.5.0（agentSelection・workerCapabilities）・2.4.0・2.3.0 とは isProtocolCompatible では別", () => {
  assert.equal(now.MESSENGER_PROTOCOL.version, "2.6.1");
  assert.equal(now.isProtocolCompatible("2.6.0", "2.6.1"), true);
  assert.equal(now.isProtocolCompatible("2.5.0", "2.6.0"), false);
  assert.equal(now.isProtocolCompatible("2.3.0", "2.4.0"), false);
});

test("max-parallel（2.4.0）: 指示と答えの guard。server-info の答えは maxParallel が有っても無くても読める", () => {
  const ask = { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: "r1", maxParallel: 4 };
  assert.ok(now.isMaxParallelMessage(ask) && now.isServerMessage(ask));
  assert.ok(now.isMaxParallelMessage({ ...ask, maxParallel: null }));
  // 範囲外・文字列も指示として受ける（server が ok: false で答える）。maxParallel の無い物は指示でない
  assert.ok(now.isMaxParallelMessage({ ...ask, maxParallel: 99 }));
  assert.equal(now.isMaxParallelMessage({ protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: "r1" }), false);
  // requestId（空でない文字列）は必須
  assert.equal(now.isMaxParallelMessage({ ...ask, requestId: undefined }), false);
  assert.equal(now.isMaxParallelMessage({ ...ask, requestId: "" }), false);
  assert.equal(now.isMaxParallelMessage({ ...ask, requestId: 1 }), false);
  const state = { setting: 4, default: 6, effective: 4 };
  const ok = { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: "r1", ok: true, maxParallel: state };
  const ng = { ...ok, ok: false, error: "範囲外", maxParallel: { setting: null, default: 6, effective: 6 } };
  assert.ok(now.isMaxParallelReply(ok) && now.isMaxParallelReply(ng) && now.parseMaxParallelReply(JSON.stringify(ng)));
  assert.equal(now.isMaxParallelMessage(ok), false, "答えは指示と取り違えない");
  assert.equal(now.isServerMessage(ok), false);
  assert.equal(now.isMaxParallelReply({ ...ng, error: undefined }), false);
  assert.equal(now.isMaxParallelReply({ ...ok, requestId: undefined }), false, "requestId の無い答えは答えでない");
  assert.equal(now.parseMaxParallelReply(JSON.stringify({ ...ok, requestId: "" })), undefined);
  assert.equal(now.parseMaxParallelReply(JSON.stringify(ok)).requestId, "r1");
  const info = { protocol: "bantou", callType: "status", order: "server-info", version: "0.11.1" };
  assert.ok(now.parseServerInfoReply(JSON.stringify({ ...info, maxParallel: state })));
  assert.ok(now.parseServerInfoReply(JSON.stringify(info)));
  assert.ok(now.isMaxParallelState(state) && !now.isMaxParallelState({ setting: "4", default: 6, effective: 4 }));
});

// ---- 2.4.0 → 2.5.0（agentSelection、workerCapabilities）。fixture は 2.3.0 / 2.4.0 の build をそのまま置いた物。
import * as old23 from "./fixtures/v2.3.0/guards.js";
import { MESSENGER_PROTOCOL as OLD23_PROTOCOL } from "./fixtures/v2.3.0/server.js";
import * as old24 from "./fixtures/v2.4.0/guards.js";
import { MESSENGER_PROTOCOL as OLD24_PROTOCOL } from "./fixtures/v2.4.0/server.js";

function fixtureHash(dirName) {
  const dir = new URL(`./fixtures/${dirName}/`, import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("protocol.json", dir), "utf8"));
  const doc = readFileSync(new URL("PROTOCOL.md", dir), "utf8");
  const canonical = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`);
  return createHash("sha256").update(canonical({ manifest, doc })).digest("hex");
}
const versionsJson = JSON.parse(readFileSync(new URL("../messenger/versions.json", import.meta.url), "utf8"));

test("fixture は 2.3.0 / 2.4.0 の定義そのもの（hash が versions.json と一致する）。2.4.0 の hash は変えていない", () => {
  assert.equal(OLD23_PROTOCOL.version, "2.3.0");
  assert.equal(OLD24_PROTOCOL.version, "2.4.0");
  assert.equal(fixtureHash("v2.3.0"), versionsJson["2.3.0"]);
  assert.equal(fixtureHash("v2.4.0"), versionsJson["2.4.0"]);
  assert.equal(versionsJson["2.4.0"], "c237a305a7df8d2aa3e1a78486cb9bb3d542bb4c2d64d312eaa25bc955754408");
});

const caps = {
  launchSchemaVersion: 1,
  agents: [
    { pluginId: "claude", models: [{ modelId: "sonnet", label: "Sonnet" }, { modelId: "opus", label: "Opus" }], defaultModelId: "sonnet" },
    { pluginId: "codex", models: [{ modelId: "gpt-5.4", label: "GPT 5.4" }] },
  ],
};
const sel = { version: 1, pluginId: "codex", modelId: "gpt-5.4" };
const infoNew = { protocol: "bantou", callType: "status", order: "server-info", version: "0.12.0", maxParallel: { setting: null, default: 6, effective: 6 }, workerCapabilities: caps };
const infoOld = { protocol: "bantou", callType: "status", order: "server-info", version: "0.11.1", maxParallel: { setting: null, default: 6, effective: 6 } };
const legacy = { ...base, center, model: "sonnet", workerArgs: ["--x"] };

test("新 server-info の応答 × 旧 guard（2.3.0 / 2.4.0）: 読めて version / maxParallel を使える。workerCapabilities は無視される", () => {
  for (const o of [old23, old24]) {
    const got = o.parseServerInfoReply(JSON.stringify(infoNew));
    assert.ok(got);
    assert.equal(got.version, "0.12.0");
  }
  assert.equal(old24.parseServerInfoReply(JSON.stringify(infoNew)).maxParallel.effective, 6);
  const got = now.parseServerInfoReply(JSON.stringify(infoNew));
  assert.ok(got && now.isWorkerCapabilities(got.workerCapabilities));
  assert.equal(now.parseServerInfoReply(JSON.stringify(infoOld)).workerCapabilities, undefined);
});

test("選択なしの launch（旧い形）: 新旧の guard が同じ判定で、意味は 1 文字も変わらない", () => {
  for (const m of [base, newLaunch, legacy]) {
    assert.ok(old23.isLaunchMessage(m) && old24.isLaunchMessage(m) && now.isLaunchMessage(m));
    const c = now.classifyLaunch(m);
    assert.equal(c.kind, "launch");
    assert.deepEqual(c.message, m);
    assert.equal(c.message.agentSelection, undefined);
  }
  assert.equal(now.classifyLaunch({ ...base, model: "-bad" }).kind, "not-launch");
  assert.equal(now.classifyLaunch({ ...base, prompt: "" }).kind, "not-launch");
  assert.equal(now.classifyLaunch("x").kind, "not-launch");
});

test("選択の在る launch を旧い guard に通すと、断られず launch と読まれる = 黙って Claude で動く。だから能力を確かめずに送ってはいけない", () => {
  const withSel = { ...base, center, agentSelection: sel };
  assert.ok(old24.isLaunchMessage(withSel), "2.4.0 の server は agentSelection を無視して launch と読む");
  assert.ok(old23.isLaunchMessage(withSel));
  assert.equal(old24.parseServerMessage(JSON.stringify(withSel)).model, undefined, "model が無い = Claude の既定");
  // 不正な選択でも旧い guard は launch と読む（旧 server では選択が効かないので、送る側が守るしかない）
  assert.ok(old24.isLaunchMessage({ ...base, agentSelection: { version: 2 } }));
  // 送る側: 旧 server（能力の通知が無い）への明示の選択は非対応。旧い形には書き換えない
  assert.deepEqual(now.checkAgentSelection(infoOld.workerCapabilities, sel), { ok: false, reason: "unsupported-server" });
  assert.deepEqual(now.checkAgentSelection(undefined, { ...sel, pluginId: "claude", modelId: "sonnet" }), { ok: false, reason: "unsupported-server" });
});

test("新 server × 旧 center: 選択なしの launch がそのまま launch", () => {
  assert.equal(now.parseLaunch(JSON.stringify(legacy)).kind, "launch");
  assert.ok(now.isServerMessage(legacy));
});

test("checkAgentSelection: 使える / 知らない plugin / 知らない model / 能力の形が崩れている / 無い", () => {
  assert.deepEqual(now.checkAgentSelection(caps, sel), { ok: true });
  assert.deepEqual(now.checkAgentSelection(caps, { ...sel, pluginId: "claude", modelId: "opus" }), { ok: true });
  assert.deepEqual(now.checkAgentSelection(caps, { ...sel, pluginId: "jai" }), { ok: false, reason: "unknown-plugin" });
  assert.deepEqual(now.checkAgentSelection(caps, { ...sel, modelId: "sonnet" }), { ok: false, reason: "unknown-model" });
  assert.deepEqual(now.checkAgentSelection({ launchSchemaVersion: 1, agents: [] }, sel), { ok: false, reason: "unknown-plugin" });
  for (const bad of [undefined, null, "x", {}, { launchSchemaVersion: 2, agents: [] }, { agents: [] }]) {
    assert.deepEqual(now.checkAgentSelection(bad, sel), { ok: false, reason: "unsupported-server" });
  }
});

test("isWorkerCapabilities: 崩れた能力は無効（重複 / 空 id / defaultModelId が models に無い / 上限超え）", () => {
  const a = (x) => ({ launchSchemaVersion: 1, agents: [{ pluginId: "codex", models: [{ modelId: "m", label: "l" }], ...x }] });
  assert.ok(now.isWorkerCapabilities(a({})) && now.isWorkerCapabilities(a({ defaultModelId: "m" })));
  assert.ok(now.isWorkerCapabilities({ launchSchemaVersion: 1, agents: [] }));
  const ng = [
    a({ defaultModelId: "zz" }), a({ defaultModelId: "" }), a({ pluginId: "" }), a({ pluginId: "Codex" }),
    a({ models: [{ modelId: "", label: "l" }] }), a({ models: [{ modelId: "m", label: "" }] }), a({ models: [{ modelId: 3, label: "l" }] }),
    a({ models: [{ modelId: "m", label: "l" }, { modelId: "m", label: "l2" }] }),
    a({ models: [{ modelId: "m", label: "l".repeat(201) }] }), a({ models: [{ modelId: "-m", label: "l" }] }),
    a({ models: Array.from({ length: 201 }, (_, i) => ({ modelId: `m${i}`, label: "l" })) }),
    { launchSchemaVersion: 1, agents: [a({}).agents[0], a({}).agents[0]] },
    { launchSchemaVersion: 1, agents: Array.from({ length: 17 }, (_, i) => ({ pluginId: `p${i}`, models: [] })) },
  ];
  for (const x of ng) assert.equal(now.isWorkerCapabilities(x), false, JSON.stringify(x).slice(0, 80));
  // 崩れていても server-info の答え自体は読める
  assert.ok(now.parseServerInfoReply(JSON.stringify({ ...infoOld, workerCapabilities: "x" })));
});

test("agentSelection の形（表）: 通る形", () => {
  const ok = [sel, { ...sel, agentOptions: {} }, { ...sel, pluginId: "claude", modelId: "opus[1m]" }, { ...sel, pluginId: "a".repeat(64) }, { ...sel, modelId: "a".repeat(200) }];
  for (const s of ok) {
    const c = now.classifyLaunch({ ...base, agentSelection: s });
    assert.equal(c.kind, "launch", JSON.stringify(s));
    assert.ok(now.isLaunchMessage({ ...base, agentSelection: s }));
    assert.deepEqual(c.message.agentSelection, s);
  }
});

test("agentSelection の形（表）: 在るのに不正な選択は『選択が不正な launch』で、parent-id と理由が読める。旧い形の launch にならない", () => {
  const raw = (s) => JSON.parse(`{"protocol":"bantou","callType":"invoke","order":"launch","parent-id":"pm1-cap","prompt":"p","ws":"ws://x","agentSelection":${s}}`);
  const rows = [
    ["余りの key", { ...sel, extra: 1 }, "malformed"],
    ["pluginId が空", { ...sel, pluginId: "" }, "malformed"],
    ["modelId が空", { ...sel, modelId: "" }, "malformed"],
    ["pluginId 無し", { version: 1, modelId: "m" }, "malformed"],
    ["modelId 無し", { version: 1, pluginId: "codex" }, "malformed"],
    ["数値の pluginId", { ...sel, pluginId: 1 }, "malformed"],
    ["数値の modelId", { ...sel, modelId: 1 }, "malformed"],
    ["null の id", { ...sel, modelId: null }, "malformed"],
    ["大文字の pluginId", { ...sel, pluginId: "Codex" }, "malformed"],
    ["- 始まりの modelId", { ...sel, modelId: "-x" }, "malformed"],
    ["大きすぎる pluginId", { ...sel, pluginId: "a".repeat(65) }, "malformed"],
    ["大きすぎる modelId", { ...sel, modelId: "a".repeat(201) }, "malformed"],
    ["agentOptions に中身", { ...sel, agentOptions: { a: 1 } }, "malformed"],
    ["agentOptions が配列", { ...sel, agentOptions: [] }, "malformed"],
    ["agentOptions が null", { ...sel, agentOptions: null }, "malformed"],
    ["version 無し", { pluginId: "codex", modelId: "m" }, "malformed"],
    ["version が文字列", { ...sel, version: "1" }, "malformed"],
    ["version 3", { ...sel, version: 3 }, "unsupported-version"],
    ["version 0", { ...sel, version: 0 }, "unsupported-version"],
    ["version 3 と未知の key", { ...sel, version: 3, future: true }, "unsupported-version"],
    ["選択が null", null, "malformed"],
    ["選択が文字列", "codex", "malformed"],
    ["選択が配列", [], "malformed"],
    ["選択が数値", 1, "malformed"],
  ];
  for (const [name, s, reason] of rows) {
    const m = { ...base, "parent-id": "pm1-cap", agentSelection: s };
    for (const c of [now.classifyLaunch(m), now.parseLaunch(JSON.stringify(m))]) {
      assert.deepEqual(c, { kind: "invalid-selection", parentId: "pm1-cap", reason }, name);
    }
    assert.equal(now.isLaunchMessage(m), false, name);
    assert.equal(now.parseServerMessage(JSON.stringify(m)), undefined, name);
  }
  // __proto__ は JSON.parse では自分の key になり、余りの key として拒否される
  const proto = raw(`{"version":1,"pluginId":"codex","modelId":"m","__proto__":{"x":1}}`);
  assert.deepEqual(now.classifyLaunch(proto), { kind: "invalid-selection", parentId: "pm1-cap", reason: "malformed" });
  const proto2 = raw(`{"version":1,"pluginId":"codex","modelId":"m","agentOptions":{"__proto__":{}}}`);
  assert.equal(now.classifyLaunch(proto2).reason, "malformed");
  assert.equal(({}).x, undefined);
  // 旧い項目との併用
  for (const x of [{ model: "sonnet" }, { workerArgs: [] }, { workerArgs: ["--x"] }, { model: "sonnet", workerArgs: ["--x"] }]) {
    assert.deepEqual(now.classifyLaunch({ ...base, ...x, agentSelection: sel }), { kind: "invalid-selection", parentId: "pm1-cap", reason: "legacy-conflict" }, JSON.stringify(x));
  }
  // 選択以外が launch でなければ、今までどおり launch ではない（parent-id が読めない物を含む）
  for (const m of [{ ...base, prompt: "", agentSelection: {} }, { ...base, "parent-id": "", agentSelection: {} }, { ...base, ws: "", agentSelection: {} }]) {
    assert.equal(now.classifyLaunch(m).kind, "not-launch");
  }
});

test("理由の種類は型付きで 6 つ。知らない plugin / model は checkAgentSelection の理由と同じ語", () => {
  const reasons = new Set();
  for (const s of [{}, { ...sel, version: 3 }]) reasons.add(now.classifyLaunch({ ...base, agentSelection: s }).reason);
  reasons.add(now.classifyLaunch({ ...base, model: "m", agentSelection: sel }).reason);
  reasons.add(now.checkAgentSelection(caps, { ...sel, pluginId: "zz" }).reason);
  reasons.add(now.checkAgentSelection(caps, { ...sel, modelId: "zz" }).reason);
  assert.deepEqual([...reasons].sort(), ["legacy-conflict", "malformed", "unknown-model", "unknown-plugin", "unsupported-version"]);
  // unavailable-plugin は server が、能力に載せた plugin を起動の時点で使えなかった時に使う（型だけで、guard は返さない）
});

test("能力の通知の知らない key（将来の版が足す項目）は無視する: 選択は照らせて、readWorkerCapabilities は既知の key だけを写す", () => {
  const future = JSON.parse(JSON.stringify(caps));
  future.updatedAt = "2027-01-01";
  future.agents[1].label = "Codex";
  future.agents[1].models[0].description = "x";
  const rows = [
    ["top", { ...caps, updatedAt: "x" }],
    ["agent", { ...caps, agents: [caps.agents[0], { ...caps.agents[1], label: "Codex" }] }],
    ["model", { ...caps, agents: [caps.agents[0], { ...caps.agents[1], models: [{ ...caps.agents[1].models[0], description: "x" }] }] }],
    ["__proto__", JSON.parse(`{"__proto__":{"x":1},"launchSchemaVersion":1,"agents":${JSON.stringify(caps.agents)}}`)],
    ["全部", future],
  ];
  for (const [name, v] of rows) {
    const got = now.parseServerInfoReply(JSON.stringify({ ...infoNew, workerCapabilities: v })).workerCapabilities;
    assert.equal(now.isWorkerCapabilities(got), true, name);
    assert.deepEqual(now.checkAgentSelection(got, sel), { ok: true }, name);
    assert.deepEqual(now.checkAgentSelection(got, { ...sel, pluginId: "claude", modelId: "sonnet" }), { ok: true }, name);
    const read = now.readWorkerCapabilities(v);
    assert.deepEqual(read, caps, name);
    assert.equal(JSON.stringify(read), JSON.stringify(caps), name);
  }
  assert.equal(future.agents[1].label, "Codex", "元の値は変えない");
  // 既知の key が崩れていれば、今までどおり無効（知らない key が在っても無くても）
  for (const bad of [undefined, null, "x", [], {}, { ...caps, launchSchemaVersion: 2 }, { ...future, agents: [{ ...future.agents[0], defaultModelId: "zz" }] }, { ...caps, agents: [{ pluginId: "codex", label: "Codex" }] }]) {
    assert.equal(now.readWorkerCapabilities(bad), undefined, JSON.stringify(bad));
    assert.deepEqual(now.checkAgentSelection(bad, sel), { ok: false, reason: "unsupported-server" });
  }
});

test("選択が在れば、旧い項目は在るか無いかだけを見る: 値の形が崩れていても legacy-conflict で親に返せる", () => {
  const broken = [{ model: null }, { model: "" }, { model: "-x" }, { model: "a b" }, { model: 1 }, { workerArgs: null }, { workerArgs: "x" }, { workerArgs: [1] }, { workerArgs: ["a\0"] }, { model: "", workerArgs: "x" }];
  for (const x of broken) {
    const name = JSON.stringify(x);
    const m = { ...base, ...x, agentSelection: sel };
    for (const c of [now.classifyLaunch(m), now.parseLaunch(JSON.stringify(m))]) assert.deepEqual(c, { kind: "invalid-selection", parentId: "pm1-cap", reason: "legacy-conflict" }, name);
    assert.equal(now.isLaunchMessage(m), false, name);
    assert.equal(now.parseServerMessage(JSON.stringify(m)), undefined, name);
    // 選択も崩れていれば、選択の理由を返す
    assert.deepEqual(now.classifyLaunch({ ...m, agentSelection: { ...sel, version: 3 } }), { kind: "invalid-selection", parentId: "pm1-cap", reason: "unsupported-version" }, name);
    assert.equal(now.classifyLaunch({ ...m, agentSelection: null }).reason, "malformed", name);
    // 選択が無ければ 2.4.0 と同じ（launch ではない）。parent-id が読めなければ、返す先が無いので launch ではない
    assert.equal(now.classifyLaunch({ ...base, ...x }).kind, "not-launch", name);
    assert.equal(old24.isLaunchMessage({ ...base, ...x }), false, name);
    for (const id of ["", null, 1, "a\0"]) assert.equal(now.classifyLaunch({ ...m, "parent-id": id }).kind, "not-launch", name);
    for (const y of [{ protocol: "x" }, { callType: "reply" }, { order: "stop" }]) assert.equal(now.classifyLaunch({ ...m, ...y }).kind, "not-launch", name);
  }
});

// ---- 2.5.0 → 2.6.0（agentSelection version 2、requestId、同期の殻）。fixture は 2.5.0 の build をそのまま置いた物。
import * as old25 from "./fixtures/v2.5.0/guards.js";
import { MESSENGER_PROTOCOL as OLD25_PROTOCOL } from "./fixtures/v2.5.0/server.js";

test("fixture は 2.5.0 の定義そのもの（hash が versions.json の 2.5.0 と一致する）。2.5.0 の hash は変えていない", () => {
  assert.equal(OLD25_PROTOCOL.version, "2.5.0");
  assert.equal(fixtureHash("v2.5.0"), versionsJson["2.5.0"]);
  assert.equal(versionsJson["2.5.0"], "2cfc0be0073bc6c33d6f237136395d3ab8b35e096b93e9645ed4d609be0596d2");
});

const sel2 = { version: 2, pluginId: "codex", modelId: "gpt-5.4", pluginVersion: "1.2.3", catalogRevision: 7 };
const launch2 = { ...base, requestId: "r-1", agentSelection: sel2 };
const caps2 = { launchSchemaVersion: 1, launchSchemaVersions: [1, 2], catalogSync: { version: 1 }, agents: [{ pluginId: "codex", models: [{ modelId: "gpt-5.4", label: "GPT 5.4" }] }] };

test("2.6.0: version 2 の選択は requestId が必須。pluginVersion は完全一致の SemVer、catalogRevision は整数", () => {
  assert.equal(now.classifyLaunch(launch2).kind, "launch");
  assert.equal(now.isLaunchMessage({ ...launch2, agentSelection: { ...sel2, agentOptions: {} } }), true);
  for (const { requestId: _r, ...noId } of [launch2]) assert.deepEqual(now.classifyLaunch(noId), { kind: "invalid-selection", parentId: "pm1-cap", reason: "malformed" });
  assert.equal(now.classifyLaunch({ ...launch2, requestId: "" }).reason, "malformed");
  const bad = [
    { pluginVersion: undefined }, { catalogRevision: undefined }, { pluginVersion: "^1.2.3" }, { pluginVersion: "1.2" }, { pluginVersion: "v1.2.3" }, { pluginVersion: ">=1.0.0" }, { pluginVersion: "1.2.3 " },
    { catalogRevision: -1 }, { catalogRevision: 1.5 }, { catalogRevision: "7" }, { catalogRevision: null }, { agentOptions: { x: 1 } }, { agentOptions: null }, { future: true },
    { pluginId: "Bad" }, { modelId: "-x" }, { config: {} }, { source: "x" },
  ];
  for (const b of bad) assert.equal(now.classifyLaunch({ ...launch2, agentSelection: { ...sel2, ...b } }).reason, "malformed", JSON.stringify(b));
  for (const v of ["1.0.0", "1.2.3-rc.1", "0.0.1+build.5"]) assert.equal(now.classifyLaunch({ ...launch2, agentSelection: { ...sel2, pluginVersion: v } }).kind, "launch", v);
  // model / workerArgs との併用は version 2 でも断る。version 1 の選択は requestId 無しで今まで通り
  assert.equal(now.classifyLaunch({ ...launch2, model: "sonnet" }).reason, "legacy-conflict");
  assert.equal(now.classifyLaunch({ ...base, agentSelection: { version: 1, pluginId: "codex", modelId: "m" } }).kind, "launch");
});

test("2.6.0: 旧い server（2.5.0）は version 2 の選択を unsupported-version で断る（launch と読まない）", () => {
  assert.deepEqual(old25.classifyLaunch(launch2), { kind: "invalid-selection", parentId: "pm1-cap", reason: "unsupported-version" });
  assert.equal(old25.isLaunchMessage(launch2), false);
});

test("2.6.0: workerCapabilities の launchSchemaVersions / catalogSync。version 2 は 2 を含む能力にだけ送れる。2.5.0 の読み手は新しい key を無視する", () => {
  assert.equal(now.isWorkerCapabilities(caps2), true);
  assert.deepEqual(now.readWorkerCapabilities(caps2), caps2);
  assert.equal(now.supportsLaunchSchema(caps2, 2), true);
  assert.equal(now.supportsCatalogSync(caps2), true);
  const v1only = { launchSchemaVersion: 1, agents: caps2.agents };
  assert.equal(now.isWorkerCapabilities(v1only), true);
  assert.equal(now.supportsLaunchSchema(v1only, 2), false);
  assert.equal(now.supportsLaunchSchema(v1only, 1), true);
  assert.equal(now.supportsCatalogSync(v1only), false);
  assert.equal(now.supportsLaunchSchema(undefined, 1), false);
  assert.deepEqual(now.checkAgentSelection(caps2, sel2), { ok: true });
  assert.deepEqual(now.checkAgentSelection(v1only, sel2), { ok: false, reason: "unsupported-server" });
  assert.deepEqual(now.checkAgentSelection(caps2, { ...sel2, pluginId: "nope" }), { ok: false, reason: "unknown-plugin" });
  assert.deepEqual(now.checkAgentSelection(caps2, { ...sel2, modelId: "nope" }), { ok: false, reason: "unknown-model" });
  assert.deepEqual(now.checkAgentSelection(v1only, { version: 1, pluginId: "codex", modelId: "gpt-5.4" }), { ok: true }, "version 1 は今まで通り");
  for (const bad of [[], [2], [1, 1], [1, 0], [1, "2"], [1.5], "x"]) assert.equal(now.isWorkerCapabilities({ ...caps2, launchSchemaVersions: bad }), false, JSON.stringify(bad));
  for (const bad of [{}, { version: 2 }, null, 1]) assert.equal(now.isWorkerCapabilities({ ...caps2, catalogSync: bad }), false, JSON.stringify(bad));
  // 2.5.0 の guard は新しい key を持つ能力を読める（知らない key は無視）
  assert.equal(old25.isWorkerCapabilities(caps2), true);
});

test("2.6.0: 起動の断りの理由", () => {
  for (const r of ["preparing", "revision-unmatched", "model-retired", "unsupported", "fetch-failed", "disabled", "auth-missing"]) assert.equal(now.isLaunchRefusalReason(r), true, r);
  for (const r of ["", "malformed", "unknown-plugin", "PREPARING", null, 1]) assert.equal(now.isLaunchRefusalReason(r), false, String(r));
  const manifest = JSON.parse(readFileSync(new URL("../messenger/protocol.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.launchRefusalReasons.enum, now.LAUNCH_REFUSAL_REASONS);
});

const P = { protocol: "bantou" };
test("2.6.0: 同期 catalog-sync / catalog-query", () => {
  const notice = { ...P, callType: "invoke", order: "catalog-sync", catalogId: "cat-1", revision: 3 };
  assert.equal(now.isCatalogSyncNotice(notice), true);
  assert.equal(now.isServerMessage(notice), true);
  assert.ok(now.parseServerMessage(JSON.stringify(notice)));
  assert.equal(old25.isServerMessage(notice), false, "旧い server は知らない形として捨てる");
  for (const b of [{ catalogId: "" }, { catalogId: 1 }, { revision: -1 }, { revision: 1.5 }, { revision: "3" }, { callType: "status" }]) assert.equal(now.isCatalogSyncNotice({ ...notice, ...b }), false, JSON.stringify(b));
  const first = { ...P, callType: "status", order: "catalog-query", requestId: "q1" };
  assert.equal(now.isCatalogQuery(first), true, "初回 = catalogId・revision 無し");
  assert.equal(now.isCatalogQuery({ ...first, catalogId: "cat-1", revision: 3 }), true);
  assert.equal(now.isCatalogQuery({ ...first, revision: 0, catalogId: "c" }), true);
  for (const b of [{ catalogId: "cat-1" }, { revision: 3 }, { requestId: "" }, { catalogId: "c", revision: -1 }]) assert.equal(now.isCatalogQuery({ ...first, ...b }), false, JSON.stringify(b));
  assert.equal(now.isBantouMessage(first), true);
  assert.equal(now.isServerMessage(first), false, "server が受ける message ではない（center が受ける）");
  assert.ok(now.parseCatalogQuery(JSON.stringify(first)));
  assert.equal(now.parseCatalogQuery("x"), undefined);
});

test("2.6.0: 応答 catalog-response（変更なし / 連続した差分 / 完全スナップショット）", () => {
  const r = { ...P, callType: "reply", order: "catalog-response", requestId: "q1", catalogId: "cat-1" };
  const unchanged = { ...r, kind: "unchanged", revision: 3 };
  const entry = { pluginId: "codex", enabled: true, anything: { x: 1 } };
  const delta = { ...r, kind: "delta", schemaVersion: 1, fromRevision: 3, revision: 4, changes: [{ op: "upsert", pluginId: "codex", entry }, { op: "disable", pluginId: "claude" }, { op: "remove", pluginId: "old" }] };
  const snap = { ...r, kind: "snapshot", schemaVersion: 1, revision: 4, plugins: [entry, { pluginId: "claude" }] };
  for (const m of [unchanged, delta, snap]) {
    assert.equal(now.isCatalogResponse(m), true, m.kind);
    assert.equal(now.isServerMessage(m), true, m.kind);
    assert.equal(old25.isServerMessage(m), false);
  }
  assert.equal(now.isCatalogResponse({ ...snap, plugins: [] }), true);
  const bad = [
    { ...unchanged, kind: "x" }, { ...unchanged, requestId: "" }, { ...unchanged, catalogId: "" }, { ...unchanged, revision: -1 }, { ...unchanged, kind: undefined },
    { ...delta, fromRevision: 4 }, { ...delta, fromRevision: 5 }, { ...delta, fromRevision: undefined }, { ...delta, changes: undefined },
    { ...delta, changes: [{ op: "upsert", pluginId: "codex" }] }, { ...delta, changes: [{ op: "upsert", pluginId: "codex", entry: { pluginId: "other" } }] },
    { ...delta, changes: [{ op: "disable", pluginId: "claude", entry }] }, { ...delta, changes: [{ op: "x", pluginId: "claude" }] }, { ...delta, changes: [{ op: "remove", pluginId: "Bad" }] },
    { ...snap, plugins: undefined }, { ...snap, schemaVersion: undefined }, { ...delta, schemaVersion: 0 }, { ...snap, plugins: [{ pluginId: "codex" }, { pluginId: "codex" }] }, { ...snap, plugins: [{ enabled: true }] }, { ...snap, plugins: [{ pluginId: "A" }] },
  ];
  bad.forEach((m, i) => assert.equal(now.isCatalogResponse(m), false, `bad ${i}`));
});

test("2.6.0: 状態 catalog-state: 適用した catalogId・revision と、プラグインごとの ready / preparing / failed + 理由", () => {
  const s = { ...P, callType: "status", order: "catalog-state", catalogId: "cat-1", revision: 4, plugins: [{ pluginId: "claude", pluginVersion: "1.0.0", state: "ready" }, { pluginId: "codex", state: "preparing" }, { pluginId: "jai", pluginVersion: "0.1.0", state: "failed", reason: "検証に失敗" }] };
  assert.equal(now.isCatalogState(s), true);
  assert.equal(now.isBantouMessage(s), true);
  assert.equal(now.isServerMessage(s), false);
  assert.ok(now.parseCatalogState(JSON.stringify(s)));
  assert.equal(now.isCatalogState({ ...s, plugins: [] }), true);
  const bad = [
    { catalogId: "" }, { revision: -1 }, { revision: undefined }, { plugins: undefined },
    { plugins: [{ pluginId: "jai", state: "failed" }] }, { plugins: [{ pluginId: "jai", state: "failed", reason: "" }] }, { plugins: [{ pluginId: "jai", state: "ready", reason: "x" }] },
    { plugins: [{ pluginId: "jai", state: "done" }] }, { plugins: [{ pluginId: "jai", state: "ready", pluginVersion: "^1" }] }, { plugins: [{ state: "ready" }] },
    { plugins: [{ pluginId: "a", state: "ready" }, { pluginId: "a", state: "preparing" }] },
  ];
  bad.forEach((b, i) => assert.equal(now.isCatalogState({ ...s, ...b }), false, `bad ${i}`));
  assert.equal(now.parseCatalogState("x"), undefined);
});

// ---- 2.6.0 → 2.6.1（断りの運び方: failed の report の request-id / refusal-reason）。fixture は 2.6.0 の build をそのまま置いた物。
import * as old26 from "./fixtures/v2.6.0/guards.js";
import { MESSENGER_PROTOCOL as OLD26_PROTOCOL, LAUNCH_REFUSAL_REASONS as OLD26_REASONS } from "./fixtures/v2.6.0/server.js";

test("fixture は 2.6.0 の定義そのもの（hash が versions.json の 2.6.0 と一致する）。2.6.0 の hash は変えていない", () => {
  assert.equal(OLD26_PROTOCOL.version, "2.6.0");
  assert.equal(fixtureHash("v2.6.0"), versionsJson["2.6.0"]);
  assert.equal(versionsJson["2.6.0"], "2213415a865070a01c820282f78646a1b56672a942efbbd8db95f8e340ec0cd6");
  assert.notEqual(versionsJson["2.6.1"], versionsJson["2.6.0"]);
});

test("2.6.1: center と server の間の形は 2.6.0 と同じ（version 2 の launch を両方が同じに読む。断りの理由も同じ 7 つ）", () => {
  const t = JSON.stringify(launch2);
  assert.deepEqual(old26.parseServerMessage(t), now.parseServerMessage(t));
  assert.deepEqual([...OLD26_REASONS], [...now.LAUNCH_REFUSAL_REASONS]);
  assert.equal(now.isProtocolCompatible(OLD26_PROTOCOL.version, now.MESSENGER_PROTOCOL.version), true);
});

test("2.6.1: readLaunchRefusal は failed・空でない request-id・7 つの理由が揃う時だけ読む", () => {
  const ok = { status: "failed", content: "worker を起こさなかった: x", "request-id": "r-1", "refusal-reason": "revision-unmatched" };
  assert.deepEqual(now.readLaunchRefusal(ok), { requestId: "r-1", reason: "revision-unmatched" });
  for (const r of now.LAUNCH_REFUSAL_REASONS) assert.deepEqual(now.readLaunchRefusal({ ...ok, "refusal-reason": r }), { requestId: "r-1", reason: r });
  const { "request-id": _i, ...noId } = ok;
  const { "refusal-reason": _r, ...noReason } = ok;
  const bad = [noId, noReason, { ...ok, status: "success" }, { ...ok, "request-id": "" }, { ...ok, "request-id": 1 }, { ...ok, "refusal-reason": "malformed" }, { ...ok, "refusal-reason": "unknown-plugin" }, { status: "failed", content: "x" }, null, "x", [ok], undefined];
  bad.forEach((b, i) => assert.equal(now.readLaunchRefusal(b), undefined, `bad ${i}`));
});
