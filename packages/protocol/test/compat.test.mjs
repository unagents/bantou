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

test("版: 2.4.0 は max-parallel と server-info の maxParallel。2.3.0 とは isProtocolCompatible では別", () => {
  assert.equal(now.isProtocolCompatible("2.4.0", "2.5.0"), false);
  assert.equal(now.MESSENGER_PROTOCOL.version, "2.5.0");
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

// ---- 2.4.0 → 2.5.0（launch の pluginId / modelId、server-info の plugins）。fixture は 3e58eeed（2.4.0）と f1dcd402（2.3.0）の build をそのまま置いた物。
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

test("fixture は 2.3.0 / 2.4.0 の定義そのもの（hash が versions.json と一致する）", () => {
  assert.equal(OLD23_PROTOCOL.version, "2.3.0");
  assert.equal(OLD24_PROTOCOL.version, "2.4.0");
  assert.equal(fixtureHash("v2.3.0"), versionsJson["2.3.0"]);
  assert.equal(fixtureHash("v2.4.0"), versionsJson["2.4.0"]);
});

const plugins = [
  { id: "claude", available: true, models: [{ id: "sonnet", label: "Sonnet" }] },
  { id: "codex", available: false, reason: { code: "not-installed", message: "codex is not installed" }, models: [] },
  { id: "jai", available: true, models: [{ id: "gpt-5.4", label: "GPT 5.4" }] },
];
const infoNew = { protocol: "bantou", callType: "status", order: "server-info", version: "0.12.0", maxParallel: { setting: null, default: 6, effective: 6 }, plugins };
const infoOld = { protocol: "bantou", callType: "status", order: "server-info", version: "0.11.1", maxParallel: { setting: null, default: 6, effective: 6 } };
const claudeNow = { ...base, center, model: "sonnet", workerArgs: ["--x"] };

test("旧 2.4.0 の送り手 × 新しい読み手: 今の形の launch がそのまま通り、pluginId 無し（= 今の Claude の経路）", () => {
  const got = now.parseServerMessage(JSON.stringify(claudeNow));
  assert.ok(got && now.isLaunchMessage(got));
  assert.equal(got.pluginId, undefined);
  assert.equal(got.modelId, undefined);
  assert.equal(got.model, "sonnet");
  assert.ok(old24.isLaunchMessage(claudeNow));
  assert.deepEqual(Object.keys(now.parseServerMessage(JSON.stringify(newLaunch))).sort(), Object.keys(newLaunch).sort());
});

test("新しい送り手の Claude の launch（新しい項目を付けない）× 旧 2.4.0 の読み手: 旧い読み手が launch と読み、新旧の guard が同じ判定", () => {
  assert.ok(old24.isLaunchMessage(claudeNow) && now.isLaunchMessage(claudeNow));
  assert.equal(now.pluginSupport(undefined, "claude").status, "supported", "旧 server には claude は今の形で送る");
  assert.equal(now.pluginSupport(infoOld, "claude").status, "supported");
});

test("新しい形の launch（pluginId / modelId 付き）× 旧 2.4.0 の読み手: 旧い読み手は断らず launch と読む（= 黙って Claude で動かす）。だから送る側が server-info で断る", () => {
  const codex = { ...base, center, pluginId: "codex", modelId: "gpt-5.4" };
  assert.ok(old24.isLaunchMessage(codex), "旧 server は新しい項目の在る launch を launch と見なす");
  assert.ok(now.isLaunchMessage(codex));
  assert.ok(old23.isLaunchMessage(codex));
  // 旧 server の server-info には plugins が無い → claude 以外は unknown（送らない）
  assert.equal(now.pluginSupport(infoOld, "codex").status, "unknown");
  assert.equal(now.pluginSupport(infoOld, "jai").status, "unknown");
});

test("旧 server の server-info（2.4.0 / 2.3.0 以前の形）× 新しい読み手: 読めて、plugins 無し = claude だけ supported、ほかは unknown", () => {
  for (const info of [infoOld, { protocol: "bantou", callType: "status", order: "server-info", version: "0.7.0" }]) {
    const got = now.parseServerInfoReply(JSON.stringify(info));
    assert.ok(got);
    assert.equal(got.plugins, undefined);
    assert.deepEqual(now.pluginSupport(got, "claude"), { status: "supported" });
    assert.deepEqual(now.pluginSupport(got, "codex"), { status: "unknown" });
  }
});

test("新しい server の server-info（plugins 付き）× 旧 2.4.0 の読み手: 旧い読み手が答えとして読み、version と maxParallel を使える。plugins は無視される", () => {
  const got = old24.parseServerInfoReply(JSON.stringify(infoNew));
  assert.ok(got);
  assert.equal(got.version, "0.12.0");
  assert.equal(got.maxParallel.effective, 6);
  assert.ok(old23.parseServerInfoReply(JSON.stringify(infoNew)));
  assert.ok(now.parseServerInfoReply(JSON.stringify(infoNew)));
});

test("pluginSupport: 新しい server の一覧（supported / unavailable / 一覧に無い / 形が崩れた一覧 / 上限超え）", () => {
  assert.deepEqual(now.pluginSupport(infoNew, "claude"), { status: "supported", models: [{ id: "sonnet", label: "Sonnet" }] });
  assert.equal(now.pluginSupport(infoNew, "jai").status, "supported");
  assert.deepEqual(now.pluginSupport(infoNew, "codex"), { status: "unavailable", reason: { code: "not-installed", message: "codex is not installed" } });
  assert.equal(now.pluginSupport(infoNew, "other").status, "unavailable");
  assert.equal(now.pluginSupport(infoNew, "Bad Id").status, "unknown");
  // 形が崩れた一覧は「分からない」: claude だけ supported（旧 server と同じ）、ほかは unknown
  const bad = [
    "x", [null], [{ id: "codex" }],
    [{ id: "codex", available: false, models: [] }],
    [{ id: "codex", available: true, reason: { code: "x", message: "y" }, models: [] }],
    [{ id: "codex", available: true, models: [{ id: "-bad", label: "l" }] }],
    [{ id: "codex", available: true, models: [{ id: "a", label: "" }] }],
    [{ id: "codex", available: true, models: [] }, { id: "codex", available: true, models: [] }],
    Array.from({ length: 17 }, (_, i) => ({ id: `p${i}`, available: true, models: [] })),
    [{ id: "codex", available: true, models: Array.from({ length: 65 }, (_, i) => ({ id: `m${i}`, label: "l" })) }],
    [{ id: "codex", available: false, reason: { code: "Bad", message: "m" }, models: [] }],
    [{ id: "codex", available: false, reason: { code: "ok", message: "m".repeat(201) }, models: [] }],
  ];
  for (const plugins of bad) {
    assert.equal(now.isPluginList(plugins), false, JSON.stringify(plugins).slice(0, 60));
    assert.equal(now.pluginSupport({ plugins }, "codex").status, "unknown");
    assert.equal(now.pluginSupport({ plugins }, "claude").status, "supported");
    // server-info の答え自体は読める（version を使える）
    assert.ok(now.parseServerInfoReply(JSON.stringify({ ...infoOld, plugins })));
  }
  assert.equal(now.pluginSupport(null, "codex").status, "unknown");
  assert.ok(now.isPluginList([]));
});

test("断る launch（2.5.0）: pluginId / modelId の形・組み合わせ", () => {
  const ok = [
    { pluginId: "codex" }, { pluginId: "codex", modelId: "gpt-5.4" }, { pluginId: "claude" },
    { pluginId: "claude", model: "sonnet", workerArgs: ["--x"] }, { pluginId: "claude", modelId: "opus[1m]" },
  ];
  for (const x of ok) assert.ok(now.isLaunchMessage({ ...base, ...x }), JSON.stringify(x));
  const ng = [
    { pluginId: "" }, { pluginId: "Codex" }, { pluginId: "1x" }, { pluginId: "a_b" }, { pluginId: "a".repeat(65) }, { pluginId: 1 }, { pluginId: null },
    { pluginId: "codex", modelId: "" }, { pluginId: "codex", modelId: "-x" }, { pluginId: "codex", modelId: "a b" }, { pluginId: "codex", modelId: "a".repeat(201) }, { pluginId: "codex", modelId: 3 },
    { modelId: "gpt-5.4" },
    { pluginId: "codex", model: "gpt-5.4" }, { pluginId: "codex", workerArgs: [] }, { pluginId: "jai", workerArgs: ["--x"] },
    { pluginId: "claude", model: "sonnet", modelId: "sonnet" },
  ];
  for (const x of ng) {
    assert.equal(now.isLaunchMessage({ ...base, ...x }), false, JSON.stringify(x));
    assert.equal(now.parseServerMessage(JSON.stringify({ ...base, ...x })), undefined);
  }
  assert.ok(now.isLaunchMessage({ ...base, pluginId: "a".repeat(64) }));
  assert.ok(now.isLaunchMessage({ ...base, pluginId: "codex", modelId: "a".repeat(200) }));
});
