/**
 * MCP Apps の試験用の独立の MCP server（Streamable HTTP、応答は JSON）。SDK を使わず JSON-RPC を素で返す。
 * 道具と resource は docs/design/mcp-apps-host.md の「契約の fixture」の通り（tools.ok と同じ 7 つ）。
 * 受けた initialize・tools/call・notifications/cancelled を記録する（Center が道具を勝手に呼ばない事の確認に使う）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const COUNTER_URI = "ui://fixture-apps/counter.html";
export const COUNTER_HTML = "<!doctype html><html><head><meta charset=\"utf-8\"><title>counter</title></head><body><output id=\"n\"></output></body></html>";
export const SLOW_TEXT = "__slow__";
/** 既定の result の上限（1 MiB）より大きく、html の上限（4 MiB）より小さい resource。 */
export const BIG_URI = "ui://fixture-apps/big.html";
export const BIG_BYTES = 1536 * 1024;

const obj = (properties?: Record<string, unknown>) => ({ type: "object", ...(properties ? { properties } : {}) });

const TOOLS: unknown[] = [
  { name: "show_counter", title: "Counter", description: "counter の値を返し、UI で表示する", inputSchema: obj({ label: { type: "string" } }), _meta: { ui: { resourceUri: COUNTER_URI, entrypoints: [{ type: "global" }] } } },
  { name: "increment", description: "counter を増やす（View からだけ呼べる）", inputSchema: obj({ by: { type: "integer" } }), _meta: { ui: { visibility: ["app"] } } },
  { name: "model_only", description: "View からは呼べない道具", inputSchema: obj(), _meta: { ui: { visibility: ["model"] } } },
  { name: "plain_echo", description: "UI の無い普通の道具", inputSchema: obj({ text: { type: "string" } }) },
  // 非推奨の形（_meta["ui/resourceUri"]）
  { name: "denied_ui", description: "UI は有るが tools.deny で許可外", inputSchema: obj(), _meta: { "ui/resourceUri": COUNTER_URI } },
  { name: "bad_uri", description: "resourceUri が ui:// でない", inputSchema: obj(), _meta: { ui: { resourceUri: "https://example.invalid/app.html" } } },
  { name: "bad_mime", description: "resource の mimeType が text/html;profile=mcp-app でない", inputSchema: obj(), _meta: { ui: { resourceUri: "ui://fixture-apps/plain.html" } } },
];

const RESOURCES: Record<string, Record<string, unknown>> = {
  [COUNTER_URI]: { uri: COUNTER_URI, mimeType: "text/html;profile=mcp-app", text: COUNTER_HTML, _meta: { ui: { csp: { connectDomains: [] }, prefersBorder: true } } },
  "ui://fixture-apps/plain.html": { uri: "ui://fixture-apps/plain.html", mimeType: "text/html", text: "<p>plain</p>" },
  "ui://fixture-apps/blob.html": { uri: "ui://fixture-apps/blob.html", mimeType: "text/html;profile=mcp-app", blob: Buffer.from(COUNTER_HTML).toString("base64") },
  [BIG_URI]: { uri: BIG_URI, mimeType: "text/html;profile=mcp-app", text: "x".repeat(BIG_BYTES) },
};

export interface FixtureOptions {
  /** 指定すると、Authorization がこの値でない要求を 401 で断る。 */
  requireAuth?: string;
  /** tools/list の 1 ページの数（既定 3。ページを辿る事の確認）。 */
  pageSize?: number;
  serverName?: string;
  /** 道具の一覧を差し替える（省略時は上の 7 つ）。 */
  tools?: unknown[];
  /** 足す画面の URI（中身は COUNTER_HTML）。 */
  screens?: string[];
  /** 道具ごとの tools/call の結果を差し替える。 */
  results?: Record<string, () => unknown>;
}

export interface Fixture {
  url: string;
  initializeParams: Array<Record<string, unknown>>;
  calls: Array<{ name: string; arguments: unknown }>;
  cancelled: unknown[];
  methods: string[];
  /** resources/read で読まれた URI。 */
  reads: string[];
  close(): Promise<void>;
}

export async function startFixture(opts: FixtureOptions = {}): Promise<Fixture> {
  const pageSize = opts.pageSize ?? 3;
  const tools = opts.tools ?? TOOLS;
  let counter = 0;
  const waiting = new Map<unknown, () => void>();
  const fx: Omit<Fixture, "url" | "close"> = { initializeParams: [], calls: [], cancelled: [], methods: [], reads: [] };

  const send = (res: ServerResponse, status: number, body?: unknown): void => {
    if (body === undefined) {
      res.writeHead(status).end();
      return;
    }
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  };

  async function handle(msg: Record<string, unknown>): Promise<unknown> {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
    fx.methods.push(String(msg.method));
    switch (msg.method) {
      case "initialize":
        fx.initializeParams.push(params);
        return ok({ protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: opts.serverName ?? "fixture-apps", version: "0.0.1" } });
      case "ping":
        return ok({});
      case "tools/list": {
        const start = params.cursor === undefined ? 0 : Number(params.cursor);
        const end = start + pageSize;
        return ok({ tools: tools.slice(start, end), ...(end < tools.length ? { nextCursor: String(end) } : {}) });
      }
      case "resources/read": {
        const uri = String(params.uri);
        fx.reads.push(uri);
        const r = opts.screens?.includes(uri) ? { uri, mimeType: "text/html;profile=mcp-app", text: COUNTER_HTML } : RESOURCES[uri];
        return r ? ok({ contents: [r] }) : fail(-32002, "resource not found");
      }
      case "tools/call": {
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        fx.calls.push({ name: String(params.name), arguments: params.arguments });
        const replaced = opts.results?.[String(params.name)];
        if (replaced) return ok(await replaced());
        const text = (t: string, structuredContent?: unknown) => ok({ content: [{ type: "text", text: t }], ...(structuredContent !== undefined ? { structuredContent } : {}) });
        switch (params.name) {
          case "show_counter":
            return text(String(counter), { count: counter, label: args.label ?? null });
          case "increment":
            counter += typeof args.by === "number" ? args.by : 1;
            return text(String(counter), { count: counter });
          case "plain_echo":
            if (args.text === SLOW_TEXT) {
              // 中止の通知が来るまで返さない（来なければ 10 秒で返す）
              await new Promise<void>((resolve) => {
                waiting.set(msg.id, resolve);
                setTimeout(resolve, 10_000).unref();
              });
              waiting.delete(msg.id);
              return fail(-32800, "cancelled");
            }
            return text(String(args.text ?? ""));
          case "big":
            return text("x".repeat(4096));
          case "model_only":
          case "denied_ui":
          case "bad_uri":
          case "bad_mime":
            return text(String(params.name));
          default:
            return fail(-32602, "unknown tool");
        }
      }
      default:
        return fail(-32601, "method not found");
    }
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (opts.requireAuth !== undefined && req.headers.authorization !== opts.requireAuth) return send(res, 401);
    if (req.method === "DELETE") return send(res, 200);
    if (req.method !== "POST") return send(res, 405);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        return send(res, 400);
      }
      if (msg.id === undefined) {
        // 通知
        fx.methods.push(String(msg.method));
        if (msg.method === "notifications/cancelled") {
          fx.cancelled.push(msg.params);
          waiting.get((msg.params as Record<string, unknown> | undefined)?.requestId)?.();
        }
        return send(res, 202);
      }
      void handle(msg).then(
        (body) => send(res, 200, body),
        () => send(res, 500),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    ...fx,
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const w of waiting.values()) w();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
