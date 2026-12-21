/** 契約の source と固定の版・対象から成果物（配布物の bytes）を取る。ソース clone・branch・ソースアーカイブは取らない。 */
import { createHash } from "node:crypto";
import { isObj } from "../contract/common.ts";
import { type CatalogPlugin } from "../contract/catalog-v1.ts";
import { type NpmSource, type ReleaseSource, normalizeSource } from "../contract/source.ts";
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
const GITHUB_PACKAGES_DOWNLOAD_HOSTS = (h: string) => h.endsWith(".githubusercontent.com");
const GITHUB_DOWNLOAD_HOSTS = (h: string) => h === "github.com" || h.endsWith(".githubusercontent.com");

/** 取得の根（API / registry）の origin と path。 */
export function npmBase(s: NpmSource): URL {
  if (s.registry === "npmjs") return new URL("https://registry.npmjs.org/");
  if (s.registry === "github-packages") return new URL("https://npm.pkg.github.com/");
  const owner = s.package.slice(1, s.package.indexOf("/"));
  return new URL(`https://${s.host}/api/packages/${encodeURIComponent(owner)}/npm/`);
}
export function releaseApiBase(s: ReleaseSource): URL {
  return s.provider === "github" ? new URL("https://api.github.com/") : new URL(`https://${s.host}/api/v1/`);
}

export class Getter {
  private secrets: string[] = [];
  constructor(private o: AcquireOptions, private rootHost: string, private extraHost: (h: string) => boolean = () => false) {}
  scrub(t: string): string { return scrub(t, this.secrets); }
  /** root host への request にだけ資格を付ける。別 host への redirect には付けない。 */
  async get(url: string, accept: string): Promise<Uint8Array> {
    const http = this.o.http ?? defaultHttp;
    const max = this.o.maxDownloadBytes ?? 256 * 1024 * 1024;
    let cur = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (cur.protocol !== "https:" || cur.username || cur.password) throw new DistributionError("url-not-allowed", `only plain https URLs are allowed (${cur.host})`);
      if (cur.host !== this.rootHost && !this.extraHost(cur.hostname)) throw new DistributionError("url-not-allowed", `host ${cur.host} is not the declared source host`);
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

const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export async function acquireNpm(s: NpmSource, version: string, artifactId: string, o: AcquireOptions): Promise<Acquired> {
  const base = npmBase(s);
  const g = new Getter(o, base.host, s.registry === "github-packages" ? GITHUB_PACKAGES_DOWNLOAD_HOSTS : () => false);
  const doc = await g.json(new URL(s.package.replace("/", "%2f"), base).href);
  const versions = doc.versions;
  const v = isObj(versions) && Object.hasOwn(versions, version) ? versions[version] : undefined;
  if (!isObj(v)) throw new DistributionError("version-mismatch", `${s.package}@${version} is not published in the registry`);
  if (v.name !== s.package || v.version !== version) throw new DistributionError("metadata-invalid", "registry metadata names a different package or version");
  const dist = isObj(v.dist) ? v.dist : null;
  const tarball = dist && typeof dist.tarball === "string" ? dist.tarball : "";
  const integrity = dist && typeof dist.integrity === "string" ? dist.integrity : "";
  let turl: URL;
  try { turl = new URL(tarball); } catch { throw new DistributionError("metadata-invalid", "dist.tarball is not a URL"); }
  if (turl.host !== base.host) throw new DistributionError("url-not-allowed", "dist.tarball points to a host other than the declared registry");
  const file = decodeURIComponent(turl.pathname.split("/").at(-1) ?? "");
  if (file !== artifactId) throw new DistributionError("no-artifact", "registry tarball does not match the catalog artifactId");
  const m = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(integrity);
  if (!m) throw new DistributionError("metadata-invalid", "registry metadata has no sha512 integrity");
  const bytes = await g.get(turl.href, "application/octet-stream");
  const got = createHash("sha512").update(bytes).digest("base64");
  if (got !== m[1]) throw new DistributionError("integrity-mismatch", "downloaded tarball does not match the registry integrity");
  return { bytes, sha256: sha256Hex(bytes), url: `${turl.host}${turl.pathname}`, origin: base.host };
}

export async function acquireRelease(s: ReleaseSource, version: string, artifactId: string, o: AcquireOptions): Promise<Acquired> {
  const base = releaseApiBase(s);
  const g = new Getter(o, base.host, s.provider === "github" ? GITHUB_DOWNLOAD_HOSTS : () => false);
  const tag = `${s.tagPrefix}${version}`;
  const rel = await g.json(new URL(`repos/${s.repo}/releases/tags/${encodeURIComponent(tag)}`, base).href);
  if (rel.tag_name !== tag || rel.draft === true) throw new DistributionError("version-mismatch", `release ${tag} not found or is a draft`);
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const a = assets.find((x) => isObj(x) && x.name === artifactId);
  if (!isObj(a)) throw new DistributionError("no-artifact", `release ${tag} has no asset ${artifactId}`);
  const url = s.provider === "github" ? a.url : a.browser_download_url;
  if (typeof url !== "string") throw new DistributionError("metadata-invalid", "asset has no download URL");
  const u = new URL(url);
  if (u.host !== base.host) throw new DistributionError("url-not-allowed", "asset URL points to a host other than the declared release host");
  const bytes = await g.get(u.href, "application/octet-stream");
  return { bytes, sha256: sha256Hex(bytes), url: `${u.host}${u.pathname}`, origin: base.host };
}

/** カタログ項目（正規化済み）の採用版・対象の成果物を取る。取れたものは未検証（SHA-256 は install で照合）。 */
export async function acquireArtifact(plugin: CatalogPlugin, target: string, o: AcquireOptions): Promise<Acquired> {
  if (!plugin.enabled) throw new DistributionError("disabled", `${plugin.pluginId} is disabled`);
  const src = normalizeSource(plugin.source);
  if (!src.ok) throw new DistributionError("source-invalid", src.problems.join("; "));
  const art = plugin.artifacts.find((a) => a.target === target);
  if (!art) throw new DistributionError("no-artifact", `no artifact for target ${target}`);
  return src.value.type === "npm"
    ? acquireNpm(src.value, plugin.pluginVersion, art.artifactId, o)
    : acquireRelease(src.value, plugin.pluginVersion, art.artifactId, o);
}
