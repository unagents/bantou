import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGraphqlHandler } from "../../../../center/src/graphql/server";
import { startHttpServer } from "../../../../center/src/http";
import { createMcpApps } from "../../../../center/src/mcp-apps";
import { closeServer } from "./guard/helpers";

// #290 の試験用: 本物の Center の HTTP・GraphQL・mcp-apps と、合成の MCP server（設定用の App を持つ）。全部 127.0.0.1。
export const CENTER_TOKEN = "settings-app-center-token-0123456789";
const MIME = "text/html;profile=mcp-app";
export const SETTINGS_URI = "ui://demo/settings";
export const REGISTER_URI = "ui://demo/register";

/** View: 素の postMessage で Host と話す。button ごとに 1 つの要求を送り、答えを #out に出す。 */
interface Opts { reach?: string; attack?: boolean; go?: { to: string; frameDomains?: string[]; now?: boolean } }
const view = (title: string, { reach, attack, go }: Opts) => `<!doctype html><html><head>${go?.now ? `<script>location.href = ${JSON.stringify(go.to)}</script>` : ""}<meta name="viewport" content="width=device-width"><style>body{font:16px sans-serif;margin:12px}button{display:block;margin:8px 0;padding:10px}</style></head><body>
<h1>${title}</h1><p id="count">未取得</p><button id="save">設定を保存</button><button id="read">登録画面を読む</button><button id="general">一般の道具を呼ぶ</button><button id="go" hidden>移る</button><p id="out"></p><p id="probe"></p>
<script>
const wait = new Map(); let n = 0;
const rq = (method, params) => new Promise((r) => { const id = ++n; wait.set(id, r); parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*"); });
const $ = (id) => document.getElementById(id);
const show = (m) => { $("out").textContent = m.error ? "error" : JSON.stringify(m.result); };
addEventListener("message", (e) => { if (e.source !== parent) return; const d = e.data;
  if (d.method === "ui/notifications/tool-result") $("count").textContent = d.params.content[0].text;
  else if (d.method === "ui/resource-teardown") parent.postMessage({ jsonrpc: "2.0", id: d.id, result: {} }, "*");
  else if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } });
$("save").onclick = async () => show(await rq("tools/call", { name: "save_setting", arguments: { on: true } }));
$("go").onclick = () => { location.href = ${JSON.stringify(go?.to ?? "")}; };
$("read").onclick = async () => show(await rq("resources/read", { uri: "${REGISTER_URI}?command=a" }));
$("general").onclick = async () => show(await rq("tools/call", { name: "general", arguments: {} }));
(async () => {
  const p = [self.origin]; const t = (f) => { try { f(); p.push("reached"); } catch { p.push("blocked"); } };
  t(() => top.document.title); t(() => localStorage.length);
  const cookie = (f) => { try { return f(); } catch { return false; } };
  p.push(cookie(() => document.cookie.includes("CF_Authorization=")) ? "auth-readable" : "auth-hidden");
  if (${!!attack}) {
    for (const c of ["CF_Authorization=evil; Path=/", "CF_Authorization=; Path=/; Max-Age=0", "CF_Authorization=evil; Path=/api", "CF_Authorization=evil; Path=/api/graphql"]) cookie(() => { document.cookie = c; });
    for (let i = 0; i < 400; i++) cookie(() => { document.cookie = "f" + i + "=1; Path=/"; });
    p.push("attacked");
  }
  await fetch(document.referrer || "/api/me").then(() => p.push("reached"), () => p.push("blocked"));
  const reach = ${JSON.stringify(reach ?? null)};
  if (reach) {
    await fetch(reach + "/api/me?reach=fetch", { mode: "no-cors", credentials: "include" }).catch(() => {});
    for (const tag of ["img", "script"]) await new Promise((r) => { const el = document.createElement(tag); el.onload = el.onerror = r; el.src = reach + "/api/me?reach=" + tag; document.body.append(el); });
    p.push("tried");
  }
  // 自分の origin の相対 URL。Sandbox の port の他の path が Web に届く配信でも、要求を出せない事を見る
  await fetch("/api/me?own=fetch").catch(() => {});
  for (const tag of ["img", "script"]) await new Promise((r) => { const el = document.createElement(tag); el.onload = el.onerror = r; el.src = "/api/me?own=" + tag; document.body.append(el); });
  p.push("own-tried");
  $("probe").textContent = p.join(" ");
  await rq("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "demo", version: "1" }, appCapabilities: {} });
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 420 } }, "*");
})();
</script></body></html>`;

const tool = (name: string, ui?: Record<string, unknown>) => ({ name, inputSchema: { type: "object" }, ...(ui ? { _meta: { ui } } : {}) });
const TOOLS = [
  tool("open_settings", { resourceUri: SETTINGS_URI, entrypoints: [{ type: "global" }] }),
  tool("save_setting", { resourceUri: REGISTER_URI, visibility: ["app"] }),
  tool("unlinked_step", { resourceUri: "ui://demo/other", visibility: ["app"] }),
  tool("general", { resourceUri: SETTINGS_URI }),
];

/** 合成の server の代わりに答える物（Superbash の照合用）。 */
export interface OtherApp { tools: unknown[]; call(name: string, args: Record<string, unknown>): unknown; read(uri: string): string }

async function startMcp(opts: Opts, other?: OtherApp) {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      if (req.method !== "POST") return void res.writeHead(req.method === "DELETE" ? 200 : 405).end();
      const m = JSON.parse(body) as { id?: number; method: string; params?: Record<string, any> };
      if (m.id === undefined) return void res.writeHead(202).end();
      const p = m.params ?? {};
      if (m.method === "tools/call") seen.push(`call ${p.name}`);
      if (m.method === "resources/read") seen.push(`read ${p.uri}`);
      const text = (t: string, more: unknown[] = []) => ({ content: [{ type: "text", text: t }, ...more] });
      const result =
        m.method === "initialize" ? { protocolVersion: p.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "demo", version: "1" } }
        : m.method === "tools/list" ? { tools: other?.tools ?? TOOLS }
        : other ? (m.method === "resources/read" ? { contents: [{ uri: p.uri, mimeType: MIME, text: other.read(p.uri) }] } : other.call(p.name, p.arguments ?? {}))
        : m.method === "resources/read" ? { contents: [{ uri: p.uri, mimeType: MIME, text: p.uri === SETTINGS_URI ? view("設定用の App", opts) : "<p>register</p>", ...(opts.go?.frameDomains ? { _meta: { ui: { csp: { frameDomains: opts.go.frameDomains } } } } : opts.reach ? { _meta: { ui: { csp: { connectDomains: [opts.reach], resourceDomains: [opts.reach] } } } } : {}) }] }
        : p.name === "open_settings" ? text("設定 3 件", [{ type: "resource_link", uri: REGISTER_URI, name: "register" }])
        : text(`${p.name} ok`);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
}

export async function startSettingsCenter(other?: OtherApp) {
  const opts: Opts = {};
  const a = await startMcp(opts, other);
  const b = await startMcp(opts);
  const servers = { demo: { type: "http", url: a.url }, second: { type: "http", url: b.url } };
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const mcpApps = createMcpApps({ connections: () => ({ version: 1, common: servers, sessions: {} }) as never, secret: () => undefined, log });
  const center = await startHttpServer({
    createServer: () => {
      throw new Error("unused");
    },
    graphql: createGraphqlHandler({ mcpApps } as never, log),
    port: 0,
    bind: "127.0.0.1",
    token: CENTER_TOKEN,
    log,
  });
  const url = `http://127.0.0.1:${center.port}`;
  const subjects: unknown[] = [];
  return {
    url,
    servers,
    logs,
    mcpApps,
    /** reach を入れると、App が CSP でその origin への通信を宣言し、実際に試す。attack は親の認証の cookie を壊そうとする。go は App が自分の枠を移す先。 */
    opts,
    /** 接続ごとに、MCP server へ届いた tools/call と resources/read。 */
    seen: a.seen,
    seenSecond: b.seen,
    /** relay した要求の利用者の識別の header（browser の試験用）。 */
    subjects,
    /** Web backend から来た 1 件を、本物の Center の /graphql へそのまま渡して答えを返す。 */
    async pass(headers: IncomingMessage["headers"], body: unknown) {
      const subject = headers["x-bantou-web-subject"];
      subjects.push(subject);
      const r = await fetch(`${url}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${CENTER_TOKEN}`, ...(subject !== undefined ? { "x-bantou-web-subject": String(subject) } : {}) },
        body: JSON.stringify(body),
      });
      return { status: r.status, text: await r.text() };
    },
    async close() {
      mcpApps.closeAll();
      await center.close();
      await Promise.all([closeServer(a.server), closeServer(b.server)]);
    },
  };
}
export type SettingsCenter = Awaited<ReturnType<typeof startSettingsCenter>>;
