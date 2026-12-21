/** 注入する HTTP。redirect は呼び出し側が検査して辿る（自動で辿らない）。 */
export type HttpRequest = { url: string; headers: Record<string, string>; /** body の上限（byte）。既定実装は超えたら読むのを中断して too-large。 */ maxBytes?: number; signal?: AbortSignal };
export type HttpResponse = { status: number; /** 小文字の header 名。 */ headers: Record<string, string>; body: Uint8Array };
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

import { DistributionError } from "./errors.ts";

export const DEFAULT_HTTP_TIMEOUT_MS = 60_000;

/** 既定: global fetch（redirect: manual）。content-length を先に見て、stream で読み、上限で中断する。 */
export const defaultHttp: Http = async (req) => {
  const res = await fetch(req.url, { headers: req.headers, redirect: "manual", signal: req.signal ?? AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS) });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const max = req.maxBytes;
  const tooLarge = () => new DistributionError("too-large", "download exceeds the size limit");
  const cl = Number(headers["content-length"]);
  if (max !== undefined && Number.isFinite(cl) && cl > max) { await res.body?.cancel().catch(() => {}); throw tooLarge(); }
  if (!res.body) return { status: res.status, headers, body: new Uint8Array(0) };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (max !== undefined && total > max) { await reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  return { status: res.status, headers, body: Buffer.concat(chunks) };
};
