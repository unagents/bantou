// Kuroco の認証 App（in-process）を createMcpApps の内部分岐で供給する経路（#254）を、合成の認証（fake-kuroco-auth）で確かめる。
// target.name は KUROCO_AUTH_TARGET_PREFIX + encodeURIComponent(登録 agent 名)。外部の MCP server は立てない。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { AUTH_APP_HOST_VIEW_META_KEY, AUTH_APP_RESOURCE_URI, createAuthMcpApp, type AuthMcpAppSource } from "@kuroco/runtime/mcp-app";
import { createMcpApps, KUROCO_AUTH_TARGET_PREFIX, type McpApps, type McpAppsDeps } from "../src/mcp-apps.js";
import type { ConnectionsData } from "../src/mcp-connections.js";
import { agentsPort, authAgent, FORM, SECRET } from "./fake-kuroco-auth.ts";

const logs: string[] = [];
const opened: McpApps[] = [];
const empty = { version: 1, common: {}, sessions: {} } as unknown as ConnectionsData;

function source(agents: Record<string, unknown>): AuthMcpAppSource {
  return agentsPort(agents) as unknown as AuthMcpAppSource;
}
function apps(over: Partial<McpAppsDeps> = {}): McpApps {
  const a = createMcpApps({ connections: () => empty, secret: () => undefined, log: (m) => logs.push(m), ...over });
  opened.push(a);
  return a;
}
const target = (agent: string) => ({ name: KUROCO_AUTH_TARGET_PREFIX + encodeURIComponent(agent) });
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** 道具の inputSchema に agent の項目が在れば、その名前を渡す。 */
function argsFor(inputSchema: unknown, agent: string): Record<string, unknown> {
  const props = isRec(inputSchema) && isRec(inputSchema.properties) ? inputSchema.properties : {};
  return "agent" in props ? { agent } : {};
}

after(() => {
  for (const a of opened) a.closeAll();
});

test("prefix は内部専用の固定値", () => {
  assert.equal(KUROCO_AUTH_TARGET_PREFIX, "__kuroco_auth__:");
});

test("tools: 登録済みの agent 名なら、SDK の認証 App と同じ道具の一覧を返す", async () => {
  const alpha = authAgent(FORM);
  const src = source({ alpha: alpha.info });
  const ref = createAuthMcpApp(src);
  const want = (ref.tools as Array<{ name: string }>).map((t) => t.name).sort();
  ref.close();
  const r = await apps({ kurocoAuth: () => src }).tools(target("alpha"));
  console.log("observed tools:", JSON.stringify({ status: r.status, tools: r.tools.map((t) => ({ name: t.name, ui: t.uiResourceUri, visibility: t.visibility, allowed: t.allowed })) }));
  assert.equal(r.status, "OK");
  assert.equal(want.length, 4);
  assert.deepEqual(r.tools.map((t) => t.name).sort(), want);
  assert.match(r.configHash, /^[0-9a-f]{32}$/);
});

test("tools: 供給元が無い・null・未登録の agent 名は OK にならず、道具を返さない", async () => {
  const alpha = authAgent(FORM);
  const src = source({ alpha: alpha.info });
  const cases: Array<[string, McpApps, string, string]> = [
    ["deps 省略", apps(), "alpha", "UNREACHABLE"],
    ["null", apps({ kurocoAuth: () => null }), "alpha", "UNREACHABLE"],
    ["未登録", apps({ kurocoAuth: () => src }), "beta", "CONFIG_ERROR"],
    ["前後の空白つき", apps({ kurocoAuth: () => src }), " alpha", "CONFIG_ERROR"],
  ];
  for (const [label, a, agent, want] of cases) {
    const r = await a.tools(target(agent));
    console.log("observed refuse:", label, r.status);
    assert.equal(r.status, want, label);
    assert.deepEqual(r.tools, [], label);
    assert.equal(a.size(), 0, label);
  }
});

test("tools: 一般の MCP 設定に同じ予約名が在っても、その設定へは繋がない（fail-closed）", async () => {
  const name = KUROCO_AUTH_TARGET_PREFIX + "alpha";
  const data = { version: 1, common: { [name]: { type: "http", url: "http://127.0.0.1:1/mcp", timeoutMs: 1000 } }, sessions: {} } as unknown as ConnectionsData;
  const r = await apps({ connections: () => data }).tools({ name });
  console.log("observed reserved:", r.status);
  assert.equal(r.status, "CONFIG_ERROR");
  assert.deepEqual(r.tools, []);
});

test("open / callTool / close: UI つきの道具で開き、状態を呼べ、閉じた後は使えない。log に秘密と Host 表示用 _meta の key を出さない", async () => {
  const alpha = authAgent(FORM);
  const beta = authAgent(FORM);
  const src = source({ alpha: alpha.info, beta: beta.info });
  const a = apps({ kurocoAuth: () => src });
  const listed = await a.tools(target("alpha"));
  assert.equal(listed.status, "OK");
  const ui = listed.tools.find((t) => t.uiResourceUri !== null);
  assert.ok(ui, "UI つきの道具が 1 つは在る");
  const o = await a.open(target("alpha"), ui.name);
  console.log("observed open:", JSON.stringify({ status: o.status, uri: o.resource?.uri, mime: o.resource?.mimeType }));
  assert.equal(o.status, "OK");
  assert.equal(typeof o.appSessionId, "string");
  assert.equal(o.resource?.uri, AUTH_APP_RESOURCE_URI);
  assert.equal(a.size(), 1);
  const id = o.appSessionId as string;

  const statusTool = listed.tools.find((t) => /status/i.test(t.name));
  assert.ok(statusTool, "状態の道具が在る");
  const own = await a.callTool({ appSessionId: id, callId: "c1", name: statusTool.name, arguments: argsFor(statusTool.inputSchema, "alpha"), origin: "USER" });
  console.log("observed call own:", JSON.stringify(own).slice(0, 600), "status() calls:", alpha.calls.status);
  assert.equal(own.status, "OK");
  assert.ok(isRec(own.result));

  // 別 agent への操作: 供給する source は対象 agent だけの参照ビューなので、beta は見えない。
  const otherArgs = argsFor(statusTool.inputSchema, "beta");
  if ("agent" in otherArgs) {
    const other = await a.callTool({ appSessionId: id, callId: "c2", name: statusTool.name, arguments: otherArgs, origin: "USER" });
    console.log("observed call other:", JSON.stringify(other).slice(0, 400), "beta status() calls:", beta.calls.status);
    assert.equal(beta.calls.status, 0);
    assert.ok(other.status !== "OK" || (isRec(other.result) && other.result.isError === true));
  } else {
    console.log("observed call other: 道具の inputSchema に agent の項目が無い（別 agent 指定の経路なし）");
  }

  assert.equal(a.close(id), true);
  assert.equal(a.size(), 0);
  const closed = await a.callTool({ appSessionId: id, callId: "c3", name: statusTool.name, arguments: argsFor(statusTool.inputSchema, "alpha"), origin: "USER" });
  assert.equal(closed.status, "CLOSED");

  const all = logs.join("\n");
  assert.ok(!all.includes(SECRET));
  assert.ok(!all.includes(AUTH_APP_HOST_VIEW_META_KEY));
});

test("agent 名は encodeURIComponent した形で受ける", async () => {
  const odd = authAgent(FORM);
  const src = source({ "a b/c": odd.info });
  const a = apps({ kurocoAuth: () => src });
  assert.equal((await a.tools(target("a b/c"))).status, "OK");
});
