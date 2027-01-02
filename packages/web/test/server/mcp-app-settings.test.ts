import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { createGraphqlRelay } from "bantou-center-client";
import { M_MCP_APP_CALL_TOOL, M_MCP_APP_CANCEL, M_MCP_APP_CLOSE, M_MCP_APP_OPEN, M_MCP_APP_OPEN_SETTINGS, M_MCP_APP_READ_RESOURCE } from "../../../ui/api/mcp-app-docs";
import { SUPERBASH, superbashCall, superbashRead, SUPERBASH_TOOLS } from "./utils/superbash-074";
import { CENTER_TOKEN, REGISTER_URI, SETTINGS_URI, startSettingsCenter, type SettingsCenter } from "./utils/mcp-app-center";

// #290: 画面と同じ document を、本物の relay と守り（graphqlRefusal）→ 本物の Center の HTTP → 合成の MCP server に通す。
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ALICE = sha("alice@example.test");
const BOB = sha("bob@example.test");

let c: SettingsCenter;

async function web(query: string, variables: Record<string, unknown>, subject: string | undefined = ALICE) {
  const relay = createGraphqlRelay({ getTarget: async () => ({ url: `${c.url}/mcp`, token: CENTER_TOKEN, source: "remote" }) as never });
  const r = await relay.forward(JSON.stringify({ query, variables }), "application/json", undefined, subject);
  let text = "";
  for await (const chunk of r.body) text += String(chunk);
  return { status: r.status, ...(JSON.parse(text) as { data?: Record<string, any>; errors?: { message: string }[] }) };
}
const open = async (toolName = "open_settings", name = "demo", subject = ALICE) => (await web(M_MCP_APP_OPEN_SETTINGS, { target: { name }, toolName }, subject)).data!.mcpAppOpen;
const call = async (id: string, name: string, args: unknown, origin: "USER" | "VIEW", subject = ALICE) =>
  (await web(M_MCP_APP_CALL_TOOL, { appSessionId: id, callId: crypto.randomUUID(), name, arguments: args, origin }, subject)).data!.mcpAppCallTool;
const read = async (id: string, uri: string, subject = ALICE) => (await web(M_MCP_APP_READ_RESOURCE, { appSessionId: id, uri }, subject)).data!.mcpAppReadResource;

describe("#290 Web の設定用の App の境界", () => {
  before(async () => void (c = await startSettingsCenter()));
  after(async () => c?.close());
  beforeEach(() => {
    c.seen.length = 0;
    c.seenSecond.length = 0;
  });

  it("設定用の App を開き、画面専用の道具と紐付いた画面だけを使い、閉じる", async () => {
    const o = await open();
    assert.equal(o.status, "OK");
    assert.equal((await call(o.appSessionId, "save_setting", {}, "VIEW")).status, "FORBIDDEN", "直接起動の結果が紐付ける前");
    assert.equal((await call(o.appSessionId, "open_settings", {}, "USER")).status, "OK");
    assert.equal((await call(o.appSessionId, "save_setting", { on: true }, "VIEW")).status, "OK");
    assert.equal((await read(o.appSessionId, `${REGISTER_URI}?command=a`)).status, "OK");
    assert.equal((await web(M_MCP_APP_CLOSE, { appSessionId: o.appSessionId })).data!.mcpAppClose, true);
    assert.equal((await call(o.appSessionId, "save_setting", {}, "VIEW")).status, "CLOSED");
    assert.deepEqual(c.seen, [`read ${SETTINGS_URI}`, "call open_settings", "call save_setting", `read ${REGISTER_URI}?command=a`]);
  });

  it("Center が拒否: 一般の道具、USER の偽装、紐付かない画面、他の道具の open。接続先へは届かない", async () => {
    const o = await open();
    await call(o.appSessionId, "open_settings", {}, "USER");
    c.seen.length = 0;
    for (const [name, args, origin] of [
      ["general", {}, "USER"],
      ["general", {}, "VIEW"],
      ["save_setting", {}, "USER"],
      ["unlinked_step", {}, "VIEW"],
      ["open_settings", { x: 1 }, "USER"],
      ["open_settings", { x: 1 }, "VIEW"],
    ] as const)
      assert.equal((await call(o.appSessionId, name, args, origin)).status, "FORBIDDEN", `${origin} ${name}`);
    for (const uri of ["ui://demo/other", "ui://demo/registers", `${REGISTER_URI}/x`, `${REGISTER_URI}#x`, "file:///etc/passwd", "https://example.invalid/"]) assert.equal((await read(o.appSessionId, uri)).status, "FORBIDDEN", uri);
    assert.equal((await open("general")).status, "FORBIDDEN");
    assert.deepEqual(c.seen, []);
  });

  it("Center が拒否: 他の利用者と Desktop は App session に触れず、元の利用者は使い続けられる", async () => {
    const o = await open();
    await call(o.appSessionId, "open_settings", {}, "USER");
    c.seen.length = 0;
    assert.equal((await call(o.appSessionId, "save_setting", {}, "VIEW", BOB)).status, "CLOSED");
    assert.equal((await read(o.appSessionId, SETTINGS_URI, BOB)).status, "CLOSED");
    assert.equal((await web(M_MCP_APP_CANCEL, { appSessionId: o.appSessionId, callId: "x" }, BOB)).data!.mcpAppCancel, false);
    assert.equal((await web(M_MCP_APP_CLOSE, { appSessionId: o.appSessionId }, BOB)).data!.mcpAppClose, false);
    const desktop = JSON.parse((await c.pass({}, { query: M_MCP_APP_CLOSE, variables: { appSessionId: o.appSessionId } })).text);
    assert.equal(desktop.data.mcpAppClose, false);
    assert.deepEqual(c.seen, []);
    assert.equal((await call(o.appSessionId, "save_setting", {}, "VIEW")).status, "OK");
  });

  it("Center が拒否: Web の利用者は Desktop の App session に触れない", async () => {
    const o = JSON.parse((await c.pass({}, { query: M_MCP_APP_OPEN, variables: { target: { name: "demo" }, toolName: "general" } })).text).data.mcpAppOpen;
    assert.equal(o.status, "OK", "Desktop は今までどおり一般の道具の UI を開ける");
    assert.equal((await call(o.appSessionId, "open_settings", {}, "USER")).status, "CLOSED");
    const d = JSON.parse((await c.pass({}, { query: M_MCP_APP_CALL_TOOL, variables: { appSessionId: o.appSessionId, callId: "d", name: "general", arguments: { x: 1 }, origin: "USER" } })).text);
    assert.equal(d.data.mcpAppCallTool.status, "OK");
  });

  it("App session は 1 つの接続に固定で、もう 1 つの接続へは届かない", async () => {
    const a = await open();
    const b = await open("open_settings", "second");
    c.seen.length = c.seenSecond.length = 0;
    await call(a.appSessionId, "open_settings", {}, "USER");
    assert.deepEqual([c.seen, c.seenSecond], [["call open_settings"], []]);
    assert.equal((await call(b.appSessionId, "save_setting", {}, "VIEW")).status, "FORBIDDEN", "片方の結果の画面は、もう片方に紐付かない");
  });

  it("Web backend が拒否: 利用者の識別が無い、settingsOnly が無い・false・変数。Center へは届かない", async () => {
    const v = { target: { name: "demo" }, toolName: "open_settings" };
    const before = c.logs.length;
    assert.equal((await web(M_MCP_APP_OPEN, v)).status, 403);
    assert.equal((await web(M_MCP_APP_OPEN_SETTINGS.replace("settingsOnly: true", "settingsOnly: false"), v)).status, 403);
    assert.equal((await web(M_MCP_APP_OPEN_SETTINGS.replace("settingsOnly: true", "settingsOnly: $s").replace("$toolName: String!)", "$toolName: String!, $s: Boolean)"), { ...v, s: true })).status, 403);
    const relay = createGraphqlRelay({ getTarget: async () => ({ url: `${c.url}/mcp`, token: CENTER_TOKEN, source: "remote" }) as never });
    for (const subject of [undefined, "", "alice@example.test"]) assert.equal((await relay.forward(JSON.stringify({ query: M_MCP_APP_OPEN_SETTINGS, variables: v }), undefined, undefined, subject)).status, 403);
    assert.equal(c.logs.length, before);
  });

  it("log に利用者の識別を出さない", () => assert.ok(c.logs.length > 0 && !c.logs.some((l) => l.includes(ALICE) || l.includes(BOB))));
});

describe("#290 Superbash v0.7.4 の宣言と URI", () => {
  before(async () => void (c = await startSettingsCenter({ tools: SUPERBASH_TOOLS, call: superbashCall, read: (uri) => superbashRead(uri, "<p>settings</p>") })));
  after(async () => c?.close());

  it("設定の一覧から登録の画面・送信・状態・取消・一覧へ戻るまで通る", async () => {
    const o = await open();
    assert.equal(o.status, "OK");
    assert.equal(o.resource.uri, SUPERBASH.SETTINGS);
    for (const [name, args, origin] of [
      ["open_settings", {}, "USER"],
      ["register_submit", { uri: SUPERBASH.screen, values: {} }, "VIEW"],
      ["register_submit", { registrationId: "r1", stepId: "s1", values: {} }, "VIEW"],
      ["register_status", { registrationId: "r1" }, "VIEW"],
      ["register_cancel", { registrationId: "r1" }, "VIEW"],
      ["open_settings", {}, "VIEW"],
    ] as const) assert.equal((await call(o.appSessionId, name, args, origin)).status, "OK", `${origin} ${name}`);
    // 名前に空白の在る command は %20 になる（query は比べない）
    for (const uri of [SUPERBASH.REGISTER, SUPERBASH.screen, SUPERBASH.STEP, `${SUPERBASH.REGISTER}?command=grp%20leaf`]) assert.equal((await read(o.appSessionId, uri)).status, "OK", uri);
  });

  it("command の実行と、model にも見せる道具は拒否する。直接起動の結果の前は登録の道具も拒否する", async () => {
    const o = await open();
    assert.equal((await call(o.appSessionId, "register_submit", { values: {} }, "VIEW")).status, "FORBIDDEN");
    await call(o.appSessionId, "open_settings", {}, "USER");
    c.seen.length = 0;
    for (const name of ["superbash", "tools_list", "register_tool"]) for (const origin of ["USER", "VIEW"] as const) assert.equal((await call(o.appSessionId, name, {}, origin)).status, "FORBIDDEN", `${origin} ${name}`);
    assert.equal((await call(o.appSessionId, "register_submit", { values: {} }, "USER")).status, "FORBIDDEN");
    assert.equal((await open("register_tool")).status, "FORBIDDEN");
    assert.deepEqual(c.seen, []);
  });
});
