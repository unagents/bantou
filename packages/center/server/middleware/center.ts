import { defineEventHandler } from "h3";
import { guard, rpcError, sendJson } from "../../src/http-handlers";
import { requestInfoOf } from "../../src/http-context";

/**
 * 口の判定と、口ごとの最初の検査（認証・Host）。通らなければここで 401 / 403 / 404 を返す（知らない path は {"error":"not found"} の 404）。
 * 判定は入口が付けた path（正規化済み・Nitro が decode する前の形）で行う。通った口は event.context.centerRoute に置き、route が読む。
 */
export default defineEventHandler((event) => {
  const req = event.node.req;
  const res = event.node.res;
  const info = requestInfoOf(req);
  if (!info) {
    // 入口（src/http-serve.ts）を通らない要求は受けない
    sendJson(res, 404, { error: "not found" });
    return;
  }
  // Nuxt が routeRules で /_nuxt/** に付ける cache-control（routeRules の設定では打ち消せない）を外し、develop と同じ応答 header にする
  res.removeHeader("cache-control");
  try {
    const route = guard(info.ctx, req, res, info.path);
    if (route) event.context.centerRoute = route;
  } catch (e) {
    // develop の口の例外と同じ（log して 500 の JSON-RPC エラー）
    info.ctx.opts.log(`HTTP 処理エラー: ${e instanceof Error ? e.message : String(e)}`);
    rpcError(res, 500, "internal error");
  }
});
