import { createHash } from "node:crypto";
import { isPlainNavigation } from "bantou-center-client";
import { defineEventHandler, setResponseHeaders, setResponseStatus } from "h3";
import { getCenterClient } from "../../utils/center/client";

// 登録済みの MCP 接続の認証用の page（#286、docs/design/mcp-auth-relay.md）。守り（plugins/00.guard.ts）の先に在る。
// method・path・query の検査は center-client の mcp-auth が行う。全 method をここで受けて、GET 以外は 405 にする。
// 投げない（Nitro の error の log に、code・state の付いた URL を残さない）。
export default defineEventHandler(async (event) => {
  // 守りが確かめた利用者を、画面からの通常の移動の時だけ伝える（docs/adr/0002）。browser の header はそのまま渡さない
  const email = isPlainNavigation(event.node.req.headers) ? event.context.access?.email : undefined;
  const r = await getCenterClient().mcpAuth.get(event.method, event.node.req.url ?? "", email && createHash("sha256").update(email).digest("hex"));
  setResponseStatus(event, r.status);
  setResponseHeaders(event, r.headers);
  return r.body;
});
