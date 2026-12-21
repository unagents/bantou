/**
 * 配布元の新版の検知と候補の検証（#82・#83 の土台）。
 * 版の一覧 → 新しい安定版から順に evaluateCandidate → 最初に通った版を返す。通らなければ現行を維持する。
 * 採用（マスタ更新）・先取り（キャッシュ配置）はここでは行わない。
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUPPORTED_CONTRACT_VERSION, isCompatibleContract, isObj, isStableVersion, parseSemVer, targetId } from "../contract/common.ts";
import { type PluginManifestV1, validateManifestV1 } from "../contract/manifest-v1.ts";
import { type CatalogArtifact } from "../contract/catalog-v1.ts";
import { type NpmSource, type PluginSource, normalizeSource } from "../contract/source.ts";
import { type AcquireOptions, Getter, acquireNpm, npmBase } from "./acquire.ts";
import { DistributionError } from "./errors.ts";
import { PACK_MANIFEST_FILE } from "./install.ts";
import { DEFAULT_TAR_LIMITS, type TarLimits, parseTgz, writeFiles } from "./tar.ts";

// ---------- hostTarget ----------

export type HostEnv = {
  platform?: string;
  arch?: string;
  /** process.report 相当。無ければ undefined（その時は file の有無で決める）。 */
  report?: { getReport(): unknown } | undefined;
  /** dir の file 名一覧。読めなければ空。 */
  listDir?: (dir: string) => string[];
};

const defaultList = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

/** この host の対象 ID。linux の libc は glibcVersionRuntime → ld-musl / ld-linux の有無の順に決める。決められなければ error（musl と決めつけない）。 */
export function hostTarget(env: HostEnv = {}): string {
  const platform = env.platform ?? process.platform;
  const arch = env.arch ?? process.arch;
  if (platform !== "linux") return targetId(platform, arch);
  const report = "report" in env ? env.report : (process as unknown as { report?: HostEnv["report"] }).report;
  let glibc = false;
  if (report && typeof report.getReport === "function") {
    try {
      const r = report.getReport();
      const h = isObj(r) && isObj(r.header) ? r.header : null;
      glibc = !!h && typeof h.glibcVersionRuntime === "string" && h.glibcVersionRuntime !== "";
    } catch { /* report が使えない時は file で決める */ }
  }
  if (glibc) return targetId(platform, arch, "gnu");
  const list = env.listDir ?? defaultList;
  const dirs = ["/lib", "/lib64", "/usr/lib", "/usr/lib64"];
  if (dirs.some((d) => list(d).some((n) => n.startsWith("ld-musl-")))) return targetId(platform, arch, "musl");
  if (dirs.some((d) => list(d).some((n) => n.startsWith("ld-linux-") || n === "libc.so.6"))) return targetId(platform, arch, "gnu");
  throw new DistributionError("source-invalid", "cannot determine the libc of this linux host (no glibc report, no ld-musl / ld-linux)");
}

// ---------- 版の一覧 ----------

export type SkippedVersion = { version: string; reason: string };
export type VersionListing = { /** 安定版のみ、新しい順。 */ versions: string[]; skipped: SkippedVersion[] };

const cmp = (a: string, b: string): number => {
  const x = parseSemVer(a)!, y = parseSemVer(b)!;
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch;
};
/** 安定版どうしの比較（a が新しければ正）。 */
export const compareStable = cmp;

/** 正規化済みの source の版の一覧。Release は A6b で実装するまで「未実装」の error。 */
export async function listVersions(source: PluginSource, o: AcquireOptions): Promise<VersionListing> {
  const s = normalizeSource(source);
  if (!s.ok) throw new DistributionError("source-invalid", s.problems.join("; "));
  if (s.value.type === "release") throw new DistributionError("not-implemented", "release source version discovery is not implemented yet (A6b)");
  return listNpm(s.value, o);
}

async function npmDoc(s: NpmSource, o: AcquireOptions): Promise<Record<string, unknown>> {
  const base = npmBase(s);
  const g = new Getter(o, base.host, s.registry === "github-packages" ? (h) => h.endsWith(".githubusercontent.com") : () => false);
  return g.json(new URL(s.package.replace("/", "%2f"), base).href);
}

async function listNpm(s: NpmSource, o: AcquireOptions): Promise<VersionListing> {
  const doc = await npmDoc(s, o);
  const versions = isObj(doc.versions) ? doc.versions : null;
  if (!versions) throw new DistributionError("metadata-invalid", "registry metadata has no versions");
  const ok: string[] = [], skipped: SkippedVersion[] = [];
  for (const [ver, meta] of Object.entries(versions)) {
    if (parseSemVer(ver) === null) { skipped.push({ version: ver, reason: "not a valid SemVer" }); continue; }
    if (!isStableVersion(ver)) { skipped.push({ version: ver, reason: "prerelease" }); continue; }
    if (!isObj(meta)) { skipped.push({ version: ver, reason: "malformed metadata" }); continue; }
    // npm に draft は無い。deprecated（文字列）と、dist が無い版（unpublish 等）を除く。
    if (typeof meta.deprecated === "string" && meta.deprecated !== "") { skipped.push({ version: ver, reason: "deprecated" }); continue; }
    if (meta.name !== s.package || meta.version !== ver) { skipped.push({ version: ver, reason: "metadata names a different package or version" }); continue; }
    if (!isObj(meta.dist) || typeof meta.dist.tarball !== "string") { skipped.push({ version: ver, reason: "no dist.tarball" }); continue; }
    ok.push(ver);
  }
  ok.sort((a, b) => cmp(b, a));
  return { versions: ok, skipped };
}

// ---------- 候補の検証 ----------

export type DiscoverOptions = AcquireOptions & {
  tarLimits?: TarLimits;
  /** 一時 dir を作る親（既定は os.tmpdir()）。 */
  tmpRoot?: string;
  /** 期待する pluginId。指定があれば manifest と一致を要求する。 */
  pluginId?: string;
  /** 互換の基準（既定 SUPPORTED_CONTRACT_VERSION）。 */
  supportedContractVersion?: string;
  /** 指定があれば、manifest の targets に含まれることを要求する。 */
  requireTarget?: string;
};

/** カタログ項目の下書き（採用は Center、先取りは Server が後で行う）。 */
export type CatalogDraft = {
  pluginId: string;
  pluginVersion: string;
  contractVersion: string;
  artifacts: CatalogArtifact[];
  models: PluginManifestV1["models"];
  settings: PluginManifestV1["settings"];
  manifest: PluginManifestV1;
};

const bad = (m: string) => new DistributionError("manifest-invalid", m);

/**
 * 版 `version` の成果物を取り、一時 dir に展開して manifest・契約・targets・entrypoint を検証する。
 * npm は 1 つの tarball が manifest の targets 全部を持つので、全 target に同じ artifactId・SHA-256 を返す。一時 dir は必ず消す。
 */
export async function evaluateCandidate(source: PluginSource, version: string, o: DiscoverOptions): Promise<CatalogDraft> {
  const s = normalizeSource(source);
  if (!s.ok) throw new DistributionError("source-invalid", s.problems.join("; "));
  if (s.value.type === "release") throw new DistributionError("not-implemented", "release source candidate evaluation is not implemented yet (A6b)");
  if (parseSemVer(version) === null) throw new DistributionError("version-mismatch", `${version} is not a valid SemVer`);
  const src = s.value;
  const doc = await npmDoc(src, o);
  const v = isObj(doc.versions) && Object.hasOwn(doc.versions, version) ? doc.versions[version] : undefined;
  const tarball = isObj(v) && isObj(v.dist) && typeof v.dist.tarball === "string" ? v.dist.tarball : "";
  let artifactId: string;
  try { artifactId = decodeURIComponent(new URL(tarball).pathname.split("/").at(-1) ?? ""); } catch { throw new DistributionError("metadata-invalid", "dist.tarball is not a URL"); }
  if (!artifactId) throw new DistributionError("metadata-invalid", "dist.tarball has no file name");
  const got = await acquireNpm(src, version, artifactId, o); // sha512 integrity は acquire が照合する
  const sha256 = createHash("sha256").update(got.bytes).digest("hex");
  const files = parseTgz(got.bytes, o.tarLimits ?? DEFAULT_TAR_LIMITS);

  const tmp = await mkdtemp(join(o.tmpRoot ?? tmpdir(), "bantou-discover-"));
  try {
    const dir = join(tmp, "pack");
    try { await writeFiles(dir, files); }
    catch (e) { throw new DistributionError("archive-invalid", `cannot write the pack: ${(e as NodeJS.ErrnoException).code ?? "error"}`); }
    const mf = files.find((f) => f.path === PACK_MANIFEST_FILE);
    if (!mf) throw bad(`${PACK_MANIFEST_FILE} is missing from the pack`);
    let j: unknown;
    try { j = JSON.parse(Buffer.from(mf.data).toString("utf8")); } catch { throw bad("manifest is not JSON"); }
    const mv = validateManifestV1(j);
    if (!mv.ok) throw bad(mv.problems.slice(0, 5).join("; "));
    const m = mv.value;
    if (o.pluginId !== undefined && m.pluginId !== o.pluginId) throw bad(`pluginId ${m.pluginId} differs from the expected ${o.pluginId}`);
    if (m.version !== version) throw bad(`manifest version ${m.version} differs from the registry version ${version}`);
    if (!isCompatibleContract(m.contractVersion, o.supportedContractVersion ?? SUPPORTED_CONTRACT_VERSION)) throw bad(`contractVersion ${m.contractVersion} is incompatible`);
    if (o.requireTarget !== undefined && !m.targets.includes(o.requireTarget)) throw bad(`manifest does not support target ${o.requireTarget}`);
    try { if (!(await lstat(join(dir, ...m.entrypoint.path.split("/")))).isFile()) throw 0; }
    catch { throw bad(`entrypoint ${m.entrypoint.path} is not in the pack`); }
    return {
      pluginId: m.pluginId, pluginVersion: m.version, contractVersion: m.contractVersion,
      artifacts: m.targets.map((target) => ({ target, artifactId, sha256 })),
      models: m.models, settings: m.settings, manifest: m,
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// ---------- 選び ----------

export type Rejection = { version: string; code: string; reason: string };
export type DiscoverResult =
  | { status: "found"; version: string; draft: CatalogDraft; rejected: Rejection[] }
  /** 今の採用版より新しい安定版が無い。 */
  | { status: "up-to-date"; skipped: SkippedVersion[] }
  /** 一覧が取れない／全候補が通らない。現行の採用版を維持する。 */
  | { status: "keep-current"; rejected: Rejection[] };

const why = (e: unknown): { code: string; reason: string } =>
  e instanceof DistributionError ? { code: e.code, reason: e.message } : { code: "error", reason: e instanceof Error ? e.message : String(e) };

/** current（今の採用版）より新しい安定版を新しい順に evaluateCandidate し、最初に通った版を返す。 */
export async function selectNewerStable(source: PluginSource, current: string, o: DiscoverOptions): Promise<DiscoverResult> {
  if (parseSemVer(current) === null) return { status: "keep-current", rejected: [{ version: current, code: "version-mismatch", reason: "current version is not a valid SemVer" }] };
  let listing: VersionListing;
  try { listing = await listVersions(source, o); }
  catch (e) { return { status: "keep-current", rejected: [{ version: "*", ...why(e) }] }; }
  const newer = listing.versions.filter((v) => cmp(v, current) > 0);
  if (newer.length === 0) return { status: "up-to-date", skipped: listing.skipped };
  const rejected: Rejection[] = [];
  for (const v of newer) {
    try { return { status: "found", version: v, draft: await evaluateCandidate(source, v, o), rejected }; }
    catch (e) { rejected.push({ version: v, ...why(e) }); }
  }
  return { status: "keep-current", rejected };
}
