import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { httpReason, MCP_PATH, normalizePath } from "./http.js";
import { attachRequest, createHttpContext, type HttpOptions } from "./http-context.js";
import type { Logger } from "./log.js";
import { attachWorkerWs } from "./worker-ws.js";

/** Nitro の node-listener の listener（.output/server/index.mjs の `listener`）。 */
export type NodeListener = (req: IncomingMessage, res: ServerResponse) => unknown;

export interface CenterHttp {
  /** 実際に待ち受けているポート（port 0 指定時の確認用）。 */
  port: number;
  /** 入口が持つ node:http の server。 */
  server: Server;
  /** 口の後始末（worker の ws・放置の掃除・全 MCP session）。server は閉じない。 */
  closeContext(): Promise<void>;
  /** 接続を全部切って server を閉じる。 */
  closeServer(): Promise<void>;
  /** closeContext と closeServer の両方（test・単体の利用）。 */
  close(): Promise<void>;
}

/** 2xx 以外を返した応答を method・path・status・理由で log に残す（SSE などの 2xx は残さない）。 */
const logNon2xx = (req: IncomingMessage, res: ServerResponse, rawPath: string, log: Logger): void => {
  const origEnd = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
  let reason = "";
  // 本文の先頭（JSON なら error の文言）を理由として拾う。応答自体は変えない
  (res as { end: unknown }).end = (...args: unknown[]): ServerResponse => {
    const chunk = args[0];
    if ((res.statusCode < 200 || res.statusCode >= 300) && (typeof chunk === "string" || Buffer.isBuffer(chunk))) {
      reason = chunk.toString("utf8");
    }
    return origEnd(...args);
  };
  res.once("finish", () => {
    if (res.statusCode >= 200 && res.statusCode < 300) return;
    log(`HTTP ${req.method ?? "?"} ${rawPath} -> ${res.statusCode}: ${httpReason(reason, res.statusMessage)} (from ${req.socket.remoteAddress ?? "?"})`);
  });
};

/**
 * center の http の待受（入口の側）。node:http の server を作り、要求ごとに HttpContext を付けて Nitro の listener に渡す。
 * worker の ws の口（/ws/worker）は Nitro の websocket（crossws）を使わず、この server の upgrade に attachWorkerWs で付ける。
 */
export async function serveCenterHttp(listener: NodeListener, opts: HttpOptions): Promise<CenterHttp> {
  const { log } = opts;
  const ctx = createHttpContext(opts);
  const server: Server = createServer((req, res) => {
    const [rawPath = "", query = ""] = (req.url ?? "").split("?", 2);
    logNon2xx(req, res, rawPath, log);
    const path = normalizePath(rawPath);
    attachRequest(req, { ctx, path, query });
    // `//mcp`・`/mcp/` を `/mcp` の route に載せる（口の判定は middleware が attachRequest の path で行う）
    req.url = query ? `${path}?${query}` : path;
    Promise.resolve()
      .then(() => listener(req, res))
      .catch((e: unknown) => {
        log(`HTTP 処理エラー: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "internal error" }, id: null }));
        }
      });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(opts.port, opts.bind, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (e) {
    await ctx.close();
    throw e;
  }
  const port = (server.address() as AddressInfo).port;
  ctx.setPort(port);
  log(`MCP http 待受: http://${opts.bind.includes(":") ? `[${opts.bind}]` : opts.bind}:${port}${MCP_PATH} (Bearer 認証${ctx.allowed ? "" : "、Host 検査なし"})`);

  const workerWs = opts.workerTracker ? attachWorkerWs(server, { token: opts.token, tracker: opts.workerTracker, log }) : undefined;

  const closeContext = async (): Promise<void> => {
    workerWs?.close();
    await ctx.close();
  };
  const closeServer = async (): Promise<void> => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  };
  return {
    port,
    server,
    closeContext,
    closeServer,
    close: async () => {
      await Promise.all([closeContext(), closeServer()]);
    },
  };
}
