/** 注入する HTTP。redirect は呼び出し側が検査して辿る（自動で辿らない）。 */
export type HttpRequest = { url: string; headers: Record<string, string> };
export type HttpResponse = { status: number; /** 小文字の header 名。 */ headers: Record<string, string>; body: Uint8Array };
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/** 既定: global fetch（redirect: manual）。 */
export const defaultHttp: Http = async (req) => {
  const res = await fetch(req.url, { headers: req.headers, redirect: "manual" });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
};
