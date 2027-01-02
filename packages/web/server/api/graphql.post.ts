import { createHash } from "node:crypto";
import { defineEventHandler, getRequestHeader, sendStream, setResponseHeaders, setResponseStatus } from "h3";
import { MAX_GRAPHQL_BYTES, readBodyLimited } from "bantou-center-client";
import { getCenterClient } from "../utils/center/client";
import { relayStream } from "../utils/relay-stream";
import { registerRelay, startRelayReport } from "../utils/relay-registry";

// GraphQL（設計書 4 の段階 B）。ブラウザの document を center の /graphql へ、center の token を付けて中継する。
// subscription は SSE（Accept: text/event-stream）なので、応答は溜めずにそのまま流す。token はブラウザへ出さない。
export default defineEventHandler(async (event) => {
  startRelayReport();
  const body = await readBodyLimited(event.node.req, MAX_GRAPHQL_BYTES);
  if (!body.ok) {
    setResponseStatus(event, 413);
    return { errors: [{ message: "body が大きすぎる" }] };
  }
  // ブラウザが切れたら（request・response のどちらの close でも）center 側の要求も止める。応答を待っている間も効く。
  const ac = new AbortController();
  const gone = () => ac.abort();
  event.node.req.on("close", gone);
  event.node.res.on("close", gone);
  // 守りが確かめた利用者。center は設定用の App をこの利用者に固定する（#290）。browser の header は使わない
  // Origin は守りがこの Web の host（と parentOrigin）に一致すると確かめた物（#286）
  const email = event.context.access?.email;
  const subject = email ? createHash("sha256").update(email).digest("hex") : undefined;
  const reply = await getCenterClient().graphql.forward(body.text, getRequestHeader(event, "accept"), ac.signal, subject, getRequestHeader(event, "origin"));
  const isSse = (reply.headers["content-type"] ?? "").toLowerCase().startsWith("text/event-stream");
  setResponseStatus(event, reply.status);
  setResponseHeaders(event, { ...reply.headers, "x-accel-buffering": "no" });
  if (ac.signal.aborted) {
    reply.close();
    return "";
  }
  if (!isSse) {
    ac.signal.addEventListener("abort", reply.close, { once: true });
    return sendStream(event, reply.body);
  }
  // 購読: center 側が切れた・終わった・error・無音の時はブラウザへの応答も閉じる（ブラウザが繋ぎ直す）
  const relay = relayStream(reply.body, reply.close);
  const user = (event.context as { access?: { email?: string } }).access?.email ?? "";
  const unregister = registerRelay(user, relay.close);
  const done = () => {
    unregister();
    relay.close();
  };
  if (ac.signal.aborted) done();
  ac.signal.addEventListener("abort", done, { once: true });
  relay.body.on("close", unregister);
  return sendStream(event, relay.body);
});
