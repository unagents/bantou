import { defineEventHandler, type H3Event } from "h3";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CenterRoute } from "../../src/http-handlers";
import { rpcError, sendJson } from "../../src/http-handlers";
import { requestInfoOf, type HttpContext, type RequestInfo } from "../../src/http-context";

type Kind = CenterRoute["kind"];

/** event を応答済みにする（node の res に直に書いた。SSE のように開いたままでも h3 に 404 を出させない）。 */
const markHandled = (event: H3Event): void => {
  (event as unknown as { _handled: boolean })._handled = true;
};

/**
 * center の route の型。middleware（server/middleware/center.ts）が判定した口（event.context.centerRoute）が kind に合う時だけ fn を呼ぶ。
 * fn は node の req / res に直に書く。投げたら 500（前の http.ts と同じ形）。
 */
export function defineCenterRoute<K extends Kind>(
  kind: K,
  fn: (ctx: HttpContext, req: IncomingMessage, res: ServerResponse, route: Extract<CenterRoute, { kind: K }>, info: RequestInfo) => Promise<void>,
) {
  return defineEventHandler(async (event) => {
    const req = event.node.req;
    const res = event.node.res;
    const info = requestInfoOf(req);
    const route = event.context.centerRoute as CenterRoute | undefined;
    if (!info || !route || route.kind !== kind) {
      sendJson(res, 404, { error: "not found" });
      markHandled(event);
      return;
    }
    try {
      await fn(info.ctx, req, res, route as Extract<CenterRoute, { kind: K }>, info);
    } catch (e) {
      info.ctx.opts.log(`HTTP 処理エラー: ${e instanceof Error ? e.message : String(e)}`);
      rpcError(res, 500, "internal error");
    }
    markHandled(event);
  });
}
