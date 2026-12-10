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

test("版: 今は 2.4.0（max-parallel と server-info の maxParallel）。2.3.0 とは isProtocolCompatible では別", () => {
  assert.equal(now.MESSENGER_PROTOCOL.version, "2.4.0");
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
