// MCP Apps の Center 側（src/mcp-apps.ts）を、独立の fixture MCP server（mcp-apps-fixture-server.ts）に通して確かめる。
// 応答の status と形は、親が固定した契約の fixture（fixtures/mcp-apps/contract.json）に合わせる。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createMcpApps, MCP_APP_MIME, MCP_APPS_EXTENSION, toAppTool, type McpApps, type McpAppsDeps } from "../src/mcp-apps.js";
import type { ConnectionsData } from "../src/mcp-connections.js";
import { BIG_BYTES, BIG_URI, COUNTER_HTML, COUNTER_URI, SLOW_TEXT, startFixture, type Fixture } from "./mcp-apps-fixture-server.js";

const contract = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "mcp-apps", "contract.json"), "utf8")) as {
  tools: { ok: { tools: unknown[]; serverName: string; serverVersion: string; httpStatus: number; status: string } };
};

let fx: Fixture;
let authFx: Fixture;
let data: ConnectionsData;
const secrets = new Map<string, string>();
const logs: string[] = [];
const opened: McpApps[] = [];

function apps(over: Partial<McpAppsDeps> = {}): McpApps {
  const a = createMcpApps({ connections: () => data, secret: (n) => secrets.get(n), log: (m) => logs.push(m), ...over });
  opened.push(a);
  return a;
}

before(async () => {
  fx = await startFixture();
  authFx = await startFixture({ requireAuth: "Bearer s3cret-value" });
  const dead = await startFixture();
  const deadUrl = dead.url;
  await dead.close();
  data = {
    version: 1,
    common: {
      "fixture-apps": { transport: "http", url: fx.url, tools: { deny: ["denied_ui"] }, timeoutMs: 5000 },
      "fixture-plain": { type: "http", url: fx.url, headers: { "X-Fixture": "1" } },
      "fixture-stdio": { command: "node", args: ["server.js"] },
      "fixture-sse": { type: "sse", url: fx.url },
      "fixture-dead": { transport: "http", url: deadUrl, timeoutMs: 3000 },
      "fixture-auth": { transport: "http", url: authFx.url, auth: { secret: "fixture-key" }, timeoutMs: 5000 },
      "fixture-noauth": { type: "http", url: authFx.url },
    },
    sessions: {},
  } as unknown as ConnectionsData;
});

after(async () => {
  for (const a of opened) a.closeAll();
  await fx.close();
  await authFx.close();
});

test("tools: 契約の tools.ok と同じ一覧を返し、道具は呼ばない。initialize で拡張を申告する", async () => {
  const before = fx.calls.length;
  const r = await apps().tools({ name: "fixture-apps" });
  const want = contract.tools.ok;
  assert.equal(r.status, want.status);
  assert.equal(r.httpStatus, want.httpStatus);
  assert.equal(r.serverName, want.serverName);
  assert.equal(r.serverVersion, want.serverVersion);
  assert.match(r.configHash, /^[0-9a-f]{32}$/);
  assert.deepEqual(r.tools, want.tools);
  assert.equal(fx.calls.length, before);
  const caps = (fx.initializeParams.at(-1)?.capabilities ?? {}) as { extensions?: Record<string, unknown> };
  assert.deepEqual(caps.extensions?.[MCP_APPS_EXTENSION], { mimeTypes: [MCP_APP_MIME] });
});

test("tools: 直接起動の宣言（globalEntrypoint）は resourceUri と entrypoints の type=global の両方が有る時だけ true（#261 E1）", async () => {
  const yes = () => true;
  const ge = (meta: unknown, allowed: (n: string) => boolean = yes) => toAppTool({ name: "t", inputSchema: { type: "object" }, ...(meta !== undefined ? { _meta: meta } : {}) }, allowed);
  const uri = "ui://x/app.html";
  assert.equal(ge({ ui: { resourceUri: uri, entrypoints: [{ type: "global" }] } })?.globalEntrypoint, true);
  assert.equal(ge({ ui: { resourceUri: uri, entrypoints: [{ type: "other" }, { type: "global" }] } })?.globalEntrypoint, true);
  // 宣言なし
  assert.equal(ge(undefined)?.globalEntrypoint, false);
  assert.equal(ge({ ui: { resourceUri: uri } })?.globalEntrypoint, false);
  assert.equal(ge({ ui: { resourceUri: uri, entrypoints: [] } })?.globalEntrypoint, false);
  // URI なし（非推奨の形だけの URI も対象にしない）
  assert.equal(ge({ ui: { entrypoints: [{ type: "global" }] } })?.globalEntrypoint, false);
  assert.equal(ge({ "ui/resourceUri": uri, ui: { entrypoints: [{ type: "global" }] } })?.globalEntrypoint, false);
  // 空文字・開けない URI（mcpAppOpen が INVALID_URI にする形）・文字列でない URI
  for (const badUri of ["", " ", "http://x/app.html", "https://x/app.html", "ui:/x/app.html", "UI://x/app.html", " ui://x/app.html", "file:///x", 1, null, { uri }, [uri]]) {
    assert.equal(ge({ ui: { resourceUri: badUri, entrypoints: [{ type: "global" }] } })?.globalEntrypoint, false, JSON.stringify(badUri));
  }
  // 不正な entrypoint
  for (const bad of ["global", { type: "global" }, ["global"], [null], [{ type: 1 }], [{ kind: "global" }], true, 1, null]) {
    assert.equal(ge({ ui: { resourceUri: uri, entrypoints: bad } })?.globalEntrypoint, false, JSON.stringify(bad));
  }
  // 異なる type だけ
  assert.equal(ge({ ui: { resourceUri: uri, entrypoints: [{ type: "inline" }, { type: "Global" }] } })?.globalEntrypoint, false);
  // 通常の定義は失われず、allowed とは独立に同じ道具へ付く
  const t = toAppTool({ name: "n", title: "T", description: "d", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: uri, visibility: ["app"], entrypoints: [{ type: "global" }] } } }, () => false);
  assert.deepEqual(t, { name: "n", title: "T", description: "d", inputSchema: { type: "object" }, uiResourceUri: uri, visibility: ["app"], allowed: false, globalEntrypoint: true });
  // fixture の server を通した一覧: 宣言付きは show_counter だけ。一覧だけでは道具を呼ばない
  const before = fx.calls.length;
  const r = await apps().tools({ name: "fixture-apps" });
  assert.equal(r.tools.length, 7);
  assert.deepEqual(r.tools.filter((x) => x.globalEntrypoint).map((x) => x.name), ["show_counter"]);
  assert.equal(fx.calls.length, before);
});

test("tools: 普通の設定 type http も対象。stdio と sse は UNSUPPORTED_TRANSPORT、無い名前は CONFIG_ERROR", async () => {
  const a = apps();
  const plain = await a.tools({ name: "fixture-plain" });
  assert.equal(plain.status, "OK");
  assert.equal(plain.tools.length, 7);
  assert.ok(plain.tools.every((t) => t.allowed));
  const n = fx.methods.length;
  for (const name of ["fixture-stdio", "fixture-sse"]) {
    const r = await a.tools({ name });
    assert.equal(r.status, "UNSUPPORTED_TRANSPORT");
    assert.deepEqual(r.tools, []);
    assert.match(r.configHash, /^[0-9a-f]{32}$/);
  }
  assert.equal(fx.methods.length, n, "対象外の接続へは何も送らない");
  assert.equal((await a.tools({ name: "no-such" })).status, "CONFIG_ERROR");
  assert.equal((await a.open({ name: "fixture-stdio" }, "x")).status, "UNSUPPORTED_TRANSPORT");
});

test("tools: 届かない先は UNREACHABLE、鍵が違えば AUTH、鍵が無ければ CONFIG_ERROR、鍵が合えば OK", async () => {
  const a = apps();
  assert.equal((await a.tools({ name: "fixture-dead" })).status, "UNREACHABLE");
  const no = await a.tools({ name: "fixture-noauth" });
  assert.equal(no.status, "AUTH");
  assert.equal(no.httpStatus, 401);
  secrets.delete("fixture-key");
  assert.equal((await a.tools({ name: "fixture-auth" })).status, "CONFIG_ERROR");
  secrets.set("fixture-key", "wrong");
  assert.equal((await a.tools({ name: "fixture-auth" })).status, "AUTH");
  secrets.set("fixture-key", "s3cret-value");
  assert.equal((await a.tools({ name: "fixture-auth" })).status, "OK");
  assert.ok(!logs.some((l) => l.includes("s3cret-value") || l.includes("127.0.0.1")), "log に鍵と URL を出さない");
});

test("open: UI resource を読むだけで道具は呼ばない。失敗は status で区別する", async () => {
  const a = apps();
  const before = fx.calls.length;
  const ok = await a.open({ name: "fixture-apps" }, "show_counter");
  assert.equal(ok.status, "OK");
  assert.ok(ok.appSessionId);
  assert.equal(ok.tool?.name, "show_counter");
  assert.deepEqual(ok.resource, { uri: COUNTER_URI, mimeType: MCP_APP_MIME, html: COUNTER_HTML, meta: { csp: { connectDomains: [] }, prefersBorder: true } });
  for (const [tool, status] of [
    ["plain_echo", "NO_UI"],
    ["denied_ui", "FORBIDDEN"],
    ["bad_uri", "INVALID_URI"],
    ["bad_mime", "INVALID_RESOURCE"],
    ["no_such_tool", "NOT_FOUND"],
  ] as const) {
    const r = await a.open({ name: "fixture-apps" }, tool);
    assert.equal(r.status, status, tool);
    assert.equal(r.appSessionId, null);
    assert.equal(r.resource, null);
  }
  assert.equal(a.size(), 1);
  assert.equal(fx.calls.length, before);
  assert.equal((await apps({ maxHtmlBytes: 16 }).open({ name: "fixture-apps" }, "show_counter")).status, "TOO_LARGE");
});

test("callTool / readResource: 同じ接続にだけ仲介し、許可と visibility を守る", async () => {
  const a = apps();
  const { appSessionId } = await a.open({ name: "fixture-apps" }, "show_counter");
  assert.ok(appSessionId);
  const call = (name: string, origin: "USER" | "VIEW", args?: unknown, callId = `c-${Math.random()}`) => a.callTool({ appSessionId, callId, name, arguments: args, origin });

  const inc = await call("increment", "VIEW", { by: 2 });
  assert.equal(inc.status, "OK");
  const shown = await call("show_counter", "USER", { label: "a" });
  assert.equal(shown.status, "OK");
  const sc = (shown.result as { structuredContent: { count: number; label: string }; content: unknown[] }).structuredContent;
  assert.equal(sc.label, "a");
  assert.ok(sc.count >= 2);

  const n = fx.calls.length;
  assert.equal((await call("model_only", "VIEW")).status, "FORBIDDEN");
  assert.equal((await call("denied_ui", "USER")).status, "FORBIDDEN");
  assert.equal((await call("denied_ui", "VIEW")).status, "FORBIDDEN");
  assert.equal((await call("big", "USER")).status, "NOT_FOUND", "tools/list に無い名前は先へ送らない");
  assert.equal((await call("plain_echo", "USER", "not-an-object")).status, "PROTOCOL");
  assert.equal(fx.calls.length, n, "断った呼び出しは先へ届かない");
  assert.equal((await call("model_only", "USER")).status, "OK");

  const read = await a.readResource(appSessionId, "ui://fixture-apps/blob.html");
  assert.equal(read.status, "OK");
  assert.equal((read.result as { contents: Array<{ blob: string }> }).contents[0]?.blob, Buffer.from(COUNTER_HTML).toString("base64"));
  assert.notEqual((await a.readResource(appSessionId, "ui://fixture-apps/none.html")).status, "OK");

  const small = apps({ maxResultBytes: 8 });
  const s2 = await small.open({ name: "fixture-apps" }, "show_counter");
  assert.equal((await small.callTool({ appSessionId: s2.appSessionId!, callId: "x", name: "plain_echo", arguments: { text: "long enough text" }, origin: "USER" })).status, "TOO_LARGE");

  // readResource の上限は result の上限（html の上限ではない）。result の上限より大きく html の上限より小さい resource は断る。
  const mid = apps({ maxResultBytes: 32, maxHtmlBytes: 4 * 1024 * 1024 });
  const s3 = await mid.open({ name: "fixture-apps" }, "show_counter");
  const over = await mid.readResource(s3.appSessionId!, "ui://fixture-apps/blob.html");
  assert.equal(over.status, "TOO_LARGE");
  assert.equal(over.result, null);

  // 既定の上限のままの実寸: 1 MiB より大きく 4 MiB より小さい resource は、readResource では断る。
  assert.ok(BIG_BYTES > 1024 * 1024 && BIG_BYTES < 4 * 1024 * 1024);
  const big = await a.readResource(appSessionId, BIG_URI);
  assert.equal(big.status, "TOO_LARGE");
  assert.equal(big.result, null);
});

test("cancel: 進行中の呼び出しを中止すると CANCELLED で返り、先へ notifications/cancelled が届く", async () => {
  const a = apps();
  const { appSessionId } = await a.open({ name: "fixture-apps" }, "show_counter");
  assert.ok(appSessionId);
  const before = fx.cancelled.length;
  const p = a.callTool({ appSessionId, callId: "slow-1", name: "plain_echo", arguments: { text: SLOW_TEXT }, origin: "USER" });
  for (let i = 0; i < 100 && !fx.calls.some((c) => (c.arguments as { text?: string } | undefined)?.text === SLOW_TEXT); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(a.cancel(appSessionId, "slow-1"), true);
  assert.equal((await p).status, "CANCELLED");
  for (let i = 0; i < 100 && fx.cancelled.length === before; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(fx.cancelled.length, before + 1);
  assert.equal(a.cancel(appSessionId, "slow-1"), false);
  assert.equal(a.cancel("no-such", "x"), false);
});

test("寿命: close の後は CLOSED、設定が変わると STALE、上限を超えると古い物から閉じ、無操作で閉じる", async () => {
  const a = apps({ maxSessions: 2 });
  const s1 = (await a.open({ name: "fixture-apps" }, "show_counter")).appSessionId!;
  assert.equal(a.close(s1), true);
  assert.equal(a.close(s1), false);
  assert.equal((await a.callTool({ appSessionId: s1, callId: "1", name: "show_counter", origin: "USER" })).status, "CLOSED");
  assert.equal((await a.readResource(s1, COUNTER_URI)).status, "CLOSED");

  const o1 = (await a.open({ name: "fixture-apps" }, "show_counter")).appSessionId!;
  const o2 = (await a.open({ name: "fixture-plain" }, "show_counter")).appSessionId!;
  const o3 = (await a.open({ name: "fixture-apps" }, "show_counter")).appSessionId!;
  assert.equal(a.size(), 2);
  assert.equal((await a.readResource(o1, COUNTER_URI)).status, "CLOSED");
  assert.equal((await a.readResource(o2, COUNTER_URI)).status, "OK");

  const saved = data;
  try {
    data = { ...saved, common: { ...saved.common, "fixture-apps": { ...(saved.common as Record<string, object>)["fixture-apps"], tools: { deny: ["denied_ui", "increment"] } } } } as unknown as ConnectionsData;
    assert.equal((await a.callTool({ appSessionId: o3, callId: "1", name: "show_counter", origin: "USER" })).status, "STALE");
    assert.equal((await a.readResource(o2, COUNTER_URI)).status, "OK", "別の接続は影響を受けない");
  } finally {
    data = saved;
  }
  assert.equal((await a.readResource(o3, COUNTER_URI)).status, "CLOSED");

  const idle = apps({ idleMs: 50 });
  const i1 = (await idle.open({ name: "fixture-apps" }, "show_counter")).appSessionId!;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(idle.size(), 0);
  assert.equal((await idle.readResource(i1, COUNTER_URI)).status, "CLOSED");
});
