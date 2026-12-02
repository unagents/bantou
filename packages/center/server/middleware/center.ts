import { defineEventHandler } from "h3";
import { guard, sendJson } from "../../src/http-handlers";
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
  const route = guard(info.ctx, req, res, info.path);
  if (route) event.context.centerRoute = route;
});
