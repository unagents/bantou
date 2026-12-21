/** 配布元の版一覧 JSON と、その中のアーカイブ（.tar.gz）を HTTPS で取る。npm・Release 固有 API・ソースアーカイブは使わない。 */
import { createHash } from "node:crypto";
import { type VersionsListV1, isObj, validateVersionsListV1 } from "@agent-hand/bantou-agent-plugin-contract";
import { type ReadConfigProvider } from "./credentials.ts";
import { DistributionError, scrub } from "./errors.ts";
import { type Http, defaultHttp } from "./http.ts";

export type AcquireOptions = {
  http?: Http;
  credentials: ReadConfigProvider;
  maxDownloadBytes?: number;
};
export type Acquired = { bytes: Uint8Array; sha256: string; url: string; origin: string };

const MAX_REDIRECTS = 3;
const HTTP_TIMEOUT_MS = 60_000;

export class Getter {
  private secrets: string[] = [];
  constructor(private o: AcquireOptions, private rootHost: string) {}
  scrub(t: string): string { return scrub(t, this.secrets); }
  /** root host への request にだけ資格を付ける。別 host への redirect には付けない。 */
  async get(url: string, accept: string): Promise<Uint8Array> {
    const http = this.o.http ?? defaultHttp;
    const max = this.o.maxDownloadBytes ?? 256 * 1024 * 1024;
    let cur = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (cur.protocol !== "https:" || cur.username || cur.password) throw new DistributionError("url-not-allowed", `only plain https URLs are allowed (${cur.host})`);
      if (cur.host !== this.rootHost) throw new DistributionError("url-not-allowed", `host ${cur.host} is not the host of the requested URL (redirects to other hosts are refused)`);
      const headers: Record<string, string> = { accept, "user-agent": "bantou-agent-bridge" };
      if (cur.host === this.rootHost) {
        const cred = await this.o.credentials(cur.host);
        if (cred) { this.secrets.push(cred.reveal()); headers.authorization = cred.authorizationHeader(); }
      }
      let res;
      try { res = await http({ url: cur.href, headers, maxBytes: max, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) }); }
      catch (e) {
        if (e instanceof DistributionError) throw e; throw new DistributionError("http-error", this.scrub(`request to ${cur.host} failed: ${e instanceof Error ? e.message : String(e)}`)); }
      if (res.status >= 300 && res.status < 400 && res.headers.location) { cur = new URL(res.headers.location, cur); continue; }
      if (res.status !== 200) throw new DistributionError("http-error", `${cur.host}${cur.pathname} returned ${res.status}`);
      const cl = Number(res.headers["content-length"]);
      if (Number.isFinite(cl) && cl > max) throw new DistributionError("too-large", "download exceeds the size limit");
      if (res.body.length > max) throw new DistributionError("too-large", "download exceeds the size limit");
      return res.body;
    }
    throw new DistributionError("http-error", "too many redirects");
  }
  async json(url: string): Promise<Record<string, unknown>> {
    const body = await this.get(url, "application/json");
    let j: unknown;
    try { j = JSON.parse(Buffer.from(body).toString("utf8")); } catch { throw new DistributionError("metadata-invalid", "metadata is not JSON"); }
    if (!isObj(j)) throw new DistributionError("metadata-invalid", "metadata is not an object");
    return j;
  }
}

export const sha256Hex = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** 版一覧 URL（https・資格なし）を取り、契約で検証する。資格は host の読み取り設定だけ。 */
export async function fetchVersionsList(listUrl: string, o: AcquireOptions): Promise<VersionsListV1> {
  const u = httpsUrl(listUrl);
  const j = await new Getter(o, u.host).json(u.href);
  const v = validateVersionsListV1(j);
  if (!v.ok) throw new DistributionError("metadata-invalid", `versions list is invalid: ${v.problems.slice(0, 5).join("; ")}`);
  return v.value;
}

function httpsUrl(s: string): URL {
  let u: URL;
  try { u = new URL(s); } catch { throw new DistributionError("url-not-allowed", "not a valid URL"); }
  if (u.protocol !== "https:" || u.username || u.password || u.hash) throw new DistributionError("url-not-allowed", `only plain https URLs are allowed (${u.host})`);
  return u;
}

/** アーカイブの参照（相対は版一覧の URL から解く。https のみ）を絶対 URL にする。 */
export function resolveArchiveUrl(listUrl: string, ref: string): string {
  return httpsUrl(new URL(ref, httpsUrl(listUrl)).href).href;
}

/** アーカイブを取る。資格は取得先 host の設定だけ。redirect は同一 host だけ。SHA-256 は呼び手が照合する（install.verifySha256）。 */
export async function acquireArchive(listUrl: string, ref: string, o: AcquireOptions): Promise<Acquired> {
  const u = new URL(resolveArchiveUrl(listUrl, ref));
  const bytes = await new Getter(o, u.host).get(u.href, "application/gzip, application/octet-stream");
  return { bytes, sha256: sha256Hex(bytes), url: `${u.host}${u.pathname}`, origin: u.host };
}
