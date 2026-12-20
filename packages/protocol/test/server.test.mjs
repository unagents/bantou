import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isLaunchMessage, isStopMessage, isAnswerMessage, isApproveMessage, isRejectMessage,
  isServerInfoMessage, isServerInfoReply, isServerMessage, isBantouMessage,
  parseServerMessage, parseServerInfoReply,
  MESSENGER_PROTOCOL, MODEL_PATTERN, isValidModel, isProtocolCompatible, isWorkerArgs,
} from "../dist/index.js";

const launch = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "w-cap", model: "sonnet", prompt: "do it", ws: "ws://c" };
const stop = { protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "w-cap" };
const answer = { protocol: "bantou", callType: "reply", order: "answer", "session-id": "s1", content: "yes" };
const approve = { protocol: "bantou", callType: "reply", order: "approve", "session-id": "s1" };
const reject = { protocol: "bantou", callType: "reply", order: "reject", "session-id": "s1" };
const serverInfo = { protocol: "bantou", callType: "status", order: "server-info" };
const serverInfoReply = { ...serverInfo, version: "0.7.0" };

test("guards accept the 7 messages", () => {
  assert.ok(isLaunchMessage(launch));
  assert.ok(isStopMessage(stop));
  assert.ok(isAnswerMessage(answer));
  assert.ok(isApproveMessage(approve));
  assert.ok(isRejectMessage(reject));
  assert.ok(isServerInfoMessage(serverInfo));
  assert.ok(isServerInfoReply(serverInfoReply));
  for (const m of [launch, stop, answer, approve, reject, serverInfo]) assert.ok(isServerMessage(m), m.order);
  for (const m of [launch, stop, answer, approve, reject, serverInfo, serverInfoReply]) assert.ok(isBantouMessage(m), m.order);
  assert.ok(!isServerMessage(serverInfoReply));
});

test("each guard accepts only its own message", () => {
  assert.ok(!isLaunchMessage(stop) && !isStopMessage(launch));
  assert.ok(!isAnswerMessage(approve) && !isApproveMessage(reject) && !isRejectMessage(answer));
  assert.ok(!isServerInfoMessage(serverInfoReply) && !isServerInfoReply(serverInfo));
});

test("extra keys are allowed; answer content may be empty", () => {
  assert.ok(isLaunchMessage({ ...launch, extra: 1 }));
  assert.ok(isAnswerMessage({ ...answer, content: "" }));
});

test("guards reject invalid input", () => {
  for (const bad of [null, undefined, 1, "x", [], {}]) assert.equal(isBantouMessage(bad), false);
  assert.equal(isLaunchMessage({ ...launch, protocol: "other" }), false);
  assert.equal(isLaunchMessage({ ...launch, callType: "reply" }), false);
  assert.equal(isLaunchMessage({ ...launch, "parent-id": "" }), false);
  assert.equal(isLaunchMessage({ ...launch, model: "-x" }), false);
  assert.equal(isLaunchMessage({ ...launch, model: null }), false);
  assert.equal(isLaunchMessage({ ...launch, model: "" }), false);
  const { model: _omit, ...noModel } = launch;
  assert.equal(isLaunchMessage(noModel), true, "model は省略できる");
  assert.equal(isLaunchMessage({ ...launch, prompt: "" }), false);
  assert.equal(isLaunchMessage({ ...launch, prompt: "a\0b" }), false);
  assert.equal(isLaunchMessage({ ...launch, ws: "" }), false);
  assert.equal(isLaunchMessage({ ...launch, ws: undefined }), false);
  assert.equal(isStopMessage({ ...stop, "parent-id": undefined }), false);
  assert.equal(isAnswerMessage({ ...answer, "session-id": "" }), false);
  assert.equal(isAnswerMessage({ ...answer, content: undefined }), false);
  assert.equal(isApproveMessage({ ...approve, "session-id": undefined }), false);
  assert.equal(isRejectMessage({ ...reject, "session-id": 1 }), false);
  assert.equal(isServerInfoReply({ ...serverInfoReply, version: "1.2" }), false);
  assert.equal(isServerInfoReply({ ...serverInfoReply, version: "v1.2.3" }), false);
  assert.equal(isServerInfoReply({ ...serverInfoReply, version: 1 }), false);
});

test("launch schema is optional and must be { type: http, url, headers? } (2.2.0: headers and Authorization are optional)", () => {
  const schema = { type: "http", url: "http://c:1/mcp/schemas" };
  const withAuth = { ...schema, headers: { Authorization: "Bearer x" } };
  assert.equal(isLaunchMessage({ ...launch, schema }), true);
  assert.equal(isLaunchMessage({ ...launch, schema: withAuth }), true, "a 2.1.0 center's schema (with Authorization) is still a launch");
  assert.equal(isLaunchMessage({ ...launch, schema: { ...schema, headers: {} } }), true);
  assert.equal(isLaunchMessage({ ...launch, schema: undefined }), true);
  assert.equal(isLaunchMessage({ ...launch, schema: { ...schema, extra: 1 } }), true);
  for (const bad of [null, "x", [], {}, { ...schema, type: "sse" }, { ...schema, url: "" }, { ...schema, url: undefined },
    { ...schema, headers: null }, { ...schema, headers: "x" }, { ...schema, headers: [] }]) {
    assert.equal(isLaunchMessage({ ...launch, schema: bad }), false, JSON.stringify(bad));
  }
  assert.deepEqual(parseServerMessage(JSON.stringify({ ...launch, schema })).schema, schema);
  assert.deepEqual(parseServerMessage(JSON.stringify({ ...launch, schema: withAuth })).schema, withAuth);
});

test("callType exec is not a message; an unknown order is ignored", () => {
  assert.equal(isBantouMessage({ protocol: "bantou", callType: "exec", order: "run" }), false);
  assert.equal(isBantouMessage({ protocol: "bantou", callType: "exec" }), false);
  assert.equal(isBantouMessage({ ...launch, order: "kick" }), false);
});

test("protocol 1.x messages do not pass the guards", () => {
  const v1 = [
    { bantou: 1, type: "kick_cap", cap_id: "c1", prompt: "go" },
    { bantou: 1, type: "stop_cap", cap_id: "c1" },
    { bantou: 1, type: "status" },
    { bantou: 1, type: "hello" },
    { bantou: 1, type: "update_server", version: "0.3.1" },
    { bantou: 1, type: "task", task_id: "t", title: "x" },
    { bantou: 1, type: "worker_report", cap_id: "c", worker_id: "w", kind: "done", text: "x", at: "t" },
    { bantou: 1, type: "retire_server" },
  ];
  for (const m of v1) assert.equal(isBantouMessage(m), false, m.type);
});

test("parseServerMessage / parseServerInfoReply", () => {
  assert.deepEqual(parseServerMessage(` ${JSON.stringify(launch)}\n`), launch);
  assert.equal(parseServerMessage("hello"), undefined);
  assert.equal(parseServerMessage("{}"), undefined);
  assert.equal(parseServerMessage(JSON.stringify(serverInfoReply)), undefined);
  assert.deepEqual(parseServerInfoReply(JSON.stringify(serverInfoReply)), serverInfoReply);
  assert.equal(parseServerInfoReply(JSON.stringify(serverInfo)), undefined);
  assert.equal(parseServerInfoReply("not json"), undefined);
});

test("model pattern", () => {
  for (const ok of ["sonnet", "opus[1m]", "claude-sonnet-5-5", "a.b_c"]) assert.ok(isValidModel(ok), ok);
  for (const bad of ["", "-x", " a", "a b", 1, undefined]) assert.equal(isValidModel(bad), false, String(bad));
});

const manifest = JSON.parse(readFileSync(new URL("../messenger/protocol.json", import.meta.url), "utf8"));

test("messenger/protocol.json matches MESSENGER_PROTOCOL and the 11 messages", () => {
  assert.equal(manifest.name, MESSENGER_PROTOCOL.protocol);
  assert.equal(manifest.version, MESSENGER_PROTOCOL.version);
  assert.equal(manifest.version, "2.5.0");
  assert.deepEqual(Object.keys(manifest.messages).sort(), ["answer", "approve", "center-info", "center-info_request", "launch", "max-parallel", "max-parallel_reply", "reject", "server-info", "server-info_reply", "stop"]);
  for (const [k, schema] of Object.entries(manifest.messages)) {
    assert.equal(schema.type, "object", k);
    assert.equal(schema.properties.protocol.const, "bantou", k);
  }
});

test("protocol.json required fields agree with the guards", () => {
  const m = manifest.messages;
  const samples = { launch, stop, answer, approve, reject, "server-info": serverInfo, "server-info_reply": serverInfoReply };
  for (const [k, v] of Object.entries(samples)) {
    // launch の model は省略できる（required に入らない）
    const expected = Object.keys(v).filter((f) => !(k === "launch" && f === "model"));
    assert.deepEqual([...m[k].required].sort(), expected.sort(), k);
    for (const f of Object.keys(v)) {
      if (f === "protocol" || f === "callType" || f === "order") assert.equal(m[k].properties[f].const, v[f], `${k}.${f}`);
      else assert.ok(f in m[k].properties, `${k}.${f}`);
    }
  }
  assert.equal(m.launch.properties.model.pattern, MODEL_PATTERN.source);
});

test("isProtocolCompatible: 同じ版・patch だけ違う版は互換", () => {
  assert.equal(isProtocolCompatible("2.0.0", "2.0.0"), true);
  assert.equal(isProtocolCompatible("2.0.0", "2.0.1"), true);
  assert.equal(isProtocolCompatible("2.0.12", "2.0.3"), true);
});

test("isProtocolCompatible: minor・major が違えば互換でない", () => {
  assert.equal(isProtocolCompatible("2.1.0", "2.0.0"), false);
  assert.equal(isProtocolCompatible("1.8.1", "2.0.0"), false);
  assert.equal(isProtocolCompatible("3.0.0", "2.0.0"), false);
});

test("isProtocolCompatible: 形が崩れた版は互換でない（どちらの引数でも）", () => {
  for (const bad of ["", "abc", "2.0", "2", "2.0.", "v2.0.0", "2.x.0", "2.0.0-beta", "2.0.0.2", " 2.0.0", undefined, null, 2.01]) {
    assert.equal(isProtocolCompatible(bad, "2.0.0"), false, String(bad));
    assert.equal(isProtocolCompatible("2.0.0", bad), false, String(bad));
  }
  assert.equal(isProtocolCompatible("", ""), false);
});

// -- 2.1.0: center / center-info ---------------------------------------------------

const center = { hosts: ["192.168.1.200", "100.64.0.1", "fd00::5"], port: 7910, token: "tok" };
const centerInfo = { protocol: "bantou", callType: "status", order: "center-info", center };
const centerInfoRequest = { protocol: "bantou", callType: "status", order: "center-info" };

test("2.1.0: launch の center は任意。形が崩れていても launch のまま（受ける側が isCenterEndpoint で見て、通らなければ center 無しとして ws で動かす）。ws は必須のまま", async () => {
  const { isCenterEndpoint } = await import("../dist/index.js");
  assert.ok(isLaunchMessage({ ...launch, center }));
  assert.ok(isLaunchMessage({ ...launch, center: { ...center, extra: 1 } }) && isCenterEndpoint({ ...center, extra: 1 }), "知らない key は通す（将来 center に項目が足されても 2.1.0 の server は読める）");
  assert.ok(isLaunchMessage(launch), "center の無い launch（2.0.0 の center）も launch");
  const { ws: _ws, ...noWs } = launch;
  assert.equal(isLaunchMessage({ ...noWs, center }), false, "ws の無い launch は launch ではない（center が在っても）");
  for (const bad of [null, "x", [], {}, { ...center, hosts: [] }, { ...center, hosts: "192.168.1.200" }, { ...center, hosts: ["a", ""] }, { ...center, hosts: ["a", 1] }, { ...center, port: 0 }, { ...center, port: 65536 }, { ...center, port: 1.5 }, { ...center, port: "7910" }, { ...center, token: "" }, { hosts: ["a"], port: 1 }]) {
    assert.equal(isCenterEndpoint(bad), false, JSON.stringify(bad));
    assert.equal(isLaunchMessage({ ...launch, center: bad }), true, JSON.stringify(bad));
    assert.equal(parseServerMessage(JSON.stringify({ ...launch, center: bad }))?.order, "launch");
  }
  assert.ok(isCenterEndpoint(center));
});

test("2.1.0: center-info（center → server は center 入り、server → center は center 無し）", async () => {
  const { isCenterInfoMessage, isCenterInfoRequest, parseCenterInfoRequest } = await import("../dist/index.js");
  assert.ok(isCenterInfoMessage(centerInfo) && !isCenterInfoRequest(centerInfo));
  assert.ok(isCenterInfoRequest(centerInfoRequest) && !isCenterInfoMessage(centerInfoRequest));
  assert.ok(isServerMessage(centerInfo), "server が受ける");
  assert.ok(!isServerMessage(centerInfoRequest), "聞き直しは server が受ける物ではない");
  assert.ok(isBantouMessage(centerInfo) && isBantouMessage(centerInfoRequest));
  assert.deepEqual(parseServerMessage(JSON.stringify(centerInfo)), centerInfo);
  assert.deepEqual(parseCenterInfoRequest(JSON.stringify(centerInfoRequest)), centerInfoRequest);
  assert.equal(parseCenterInfoRequest(JSON.stringify(centerInfo)), undefined);
  assert.equal(parseCenterInfoRequest("x"), undefined);
  // center の形が崩れた物は、知らせでも聞き直しでもない
  const broken = { ...centerInfo, center: { ...center, hosts: [] } };
  assert.ok(!isCenterInfoMessage(broken) && !isCenterInfoRequest(broken) && !isBantouMessage(broken));
  // server-info とは混ざらない
  assert.ok(!isServerInfoMessage(centerInfo) && !isServerInfoMessage(centerInfoRequest) && !isServerInfoReply(centerInfo));
});

test("2.1.0: centerWsUrl / centerWsUrls（path は固定、IPv6 は []、token は encode、重複は 1 個）", async () => {
  const { centerWsUrl, centerWsUrls, WORKER_WS_PATH } = await import("../dist/index.js");
  assert.equal(WORKER_WS_PATH, "/ws/worker");
  assert.equal(centerWsUrl({ port: 7910, token: "a b" }, "10.0.0.5"), "ws://10.0.0.5:7910/ws/worker?token=a%20b");
  assert.equal(centerWsUrl({ port: 1, token: "t" }, "fd00::5"), "ws://[fd00::5]:1/ws/worker?token=t");
  assert.equal(centerWsUrl({ port: 1, token: "t" }, "[fd00::5]"), "ws://[fd00::5]:1/ws/worker?token=t");
  assert.deepEqual(centerWsUrls({ hosts: ["a", "b", "a"], port: 2, token: "t" }), ["ws://a:2/ws/worker?token=t", "ws://b:2/ws/worker?token=t"]);
});

test("2.1.0 から: protocol.json に launch.center・center-info・center-info_request が在り、型と揃う", () => {
  const manifest = JSON.parse(readFileSync(new URL("../messenger/protocol.json", import.meta.url), "utf8"));
  assert.equal(manifest.version, "2.5.0");
  assert.ok(manifest.messages.launch.required.includes("ws"), "ws は必須のまま");
  assert.ok(!manifest.messages.launch.required.includes("center"), "center は任意");
  for (const c of [manifest.messages.launch.properties.center, manifest.messages["center-info"].properties.center]) {
    assert.deepEqual(c.required, ["hosts", "port", "token"]);
    assert.equal(c.properties.hosts.minItems, 1);
  }
  assert.deepEqual(manifest.messages["center-info"].required, ["protocol", "callType", "order", "center"]);
  assert.deepEqual(manifest.messages["center-info_request"].required, ["protocol", "callType", "order"]);
});

test("2.2.0: protocol.json の launch.schema は type と url が必須、headers は任意で Authorization を求めない", () => {
  const manifest = JSON.parse(readFileSync(new URL("../messenger/protocol.json", import.meta.url), "utf8"));
  const schema = manifest.messages.launch.properties.schema;
  assert.deepEqual(schema.required, ["type", "url"]);
  assert.equal(schema.properties.headers.type, "object");
  assert.equal(schema.properties.headers.required, undefined);
  assert.ok(!JSON.stringify(schema).includes("Authorization"));
});

test("2.3.0: launch workerArgs is optional and must be an array of strings without NUL; another shape is not a launch", () => {
  assert.equal(isLaunchMessage(launch), true, "without workerArgs (a 2.2.0 center)");
  for (const ok of [[], ["--verbose"], ["--settings", '{"a":1}'], [""], ["--add-dir", "/a b"]]) {
    assert.equal(isLaunchMessage({ ...launch, workerArgs: ok }), true, JSON.stringify(ok));
    assert.equal(isWorkerArgs(ok), true, JSON.stringify(ok));
  }
  for (const bad of [null, "x", "--verbose", {}, { 0: "a" }, [1], ["a", null], [["a"]], ["a\0b"], [undefined]]) {
    assert.equal(isLaunchMessage({ ...launch, workerArgs: bad }), false, JSON.stringify(bad));
    assert.equal(parseServerMessage(JSON.stringify({ ...launch, workerArgs: bad })), undefined, JSON.stringify(bad));
  }
  const got = parseServerMessage(JSON.stringify({ ...launch, workerArgs: ["--settings", '{"a":1}'] }));
  assert.deepEqual(got.workerArgs, ["--settings", '{"a":1}']);
  assert.equal(parseServerMessage(JSON.stringify(launch)).workerArgs, undefined);
});

test("2.3.0: protocol.json の launch.workerArgs は任意の文字の配列", () => {
  const manifest = JSON.parse(readFileSync(new URL("../messenger/protocol.json", import.meta.url), "utf8"));
  const wa = manifest.messages.launch.properties.workerArgs;
  assert.equal(wa.type, "array");
  assert.deepEqual(wa.items, { type: "string" });
  assert.ok(!manifest.messages.launch.required.includes("workerArgs"));
  assert.equal(manifest.messages.launch.additionalProperties, true);
});

test("2.5.0: workerArgs keeps the 2.3.0 grammar (array of strings, no NUL, Claude only): a non-Claude launch with workerArgs is not a launch", () => {
  const { model: _m, ...noModel } = launch;
  const base = { ...noModel, modelId: "m1" };
  assert.equal(isLaunchMessage({ ...base, pluginId: "codex" }), true);
  assert.equal(isLaunchMessage({ ...base, pluginId: "codex", workerArgs: [] }), false);
  assert.equal(isLaunchMessage({ ...base, pluginId: "codex", workerArgs: ["--x"] }), false);
  assert.equal(parseServerMessage(JSON.stringify({ ...base, pluginId: "codex", workerArgs: ["--x"] })), undefined);
  assert.equal(isLaunchMessage({ ...base, pluginId: "claude", workerArgs: ["--x"] }), true);
  assert.equal(isLaunchMessage({ ...base, pluginId: "claude", workerArgs: ["a\0b"] }), false);
  assert.equal(isLaunchMessage({ ...base, pluginId: "claude", workerArgs: [1] }), false);
});
