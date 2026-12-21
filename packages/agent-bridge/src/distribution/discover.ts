/**
 * 配布元の新版の検知と候補の検証（#82・#83 の土台）。
 * 版の一覧 → 新しい安定版から順に evaluateCandidate → 最初に通った版を返す。通らなければ現行を維持する。
 * 採用（マスタ更新）・先取り（キャッシュ配置）はここでは行わない。
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { SUPPORTED_CONTRACT_VERSION, isCompatibleContract, isObj, isStableVersion, isTargetId, parseSemVer, targetId } from "../contract/common.ts";
import { type PluginManifestV1, validateManifestV1 } from "../contract/manifest-v1.ts";
import { type CatalogArtifact } from "../contract/catalog-v1.ts";
import { type NpmSource, type PluginSource, type ReleaseSource, normalizeSource } from "../contract/source.ts";
import { type AcquireOptions, Getter, acquireNpm, acquireRelease, npmBase, releaseApiBase } from "./acquire.ts";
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
  if (platform !== "linux") {
    const id = targetId(platform, arch);
    if (!isTargetId(id)) throw new DistributionError("source-invalid", `unsupported host target ${id}`);
    return id;
  }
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

/** 数字の文字列（先頭 0 なし）の比較。桁数 → 辞書順（Number の精度に依らない）。 */
const cmpNum = (a: string, b: string): number => (a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0);
const cmp = (a: string, b: string): number => {
  const x = a.split(/[-+]/)[0]!.split("."), y = b.split(/[-+]/)[0]!.split(".");
  return cmpNum(x[0]!, y[0]!) || cmpNum(x[1]!, y[1]!) || cmpNum(x[2]!, y[2]!);
};
/** 安定版どうしの比較（a が新しければ正）。 */
export const compareStable = cmp;

/** 正規化済みの source の版の一覧。Release で pluginId があれば、成果物の名前に合う asset が無い版も除く。 */
export async function listVersions(source: PluginSource, o: AcquireOptions & { pluginId?: string; maxPages?: number }): Promise<VersionListing> {
  const s = normalizeSource(source);
  if (!s.ok) throw new DistributionError("source-invalid", s.problems.join("; "));
  if (s.value.type === "release") return listRelease(s.value, o);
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

// ---------- Release ----------

/** releases の一覧を取るページ数の上限。 */
export const MAX_RELEASE_PAGES = 10;
const RELEASE_PAGE_SIZE = 100;

function releaseGetter(s: ReleaseSource, o: AcquireOptions): { g: Getter; base: URL } {
  const base = releaseApiBase(s);
  return { g: new Getter(o, base.host, s.provider === "github" ? (h) => h === "github.com" || h.endsWith(".githubusercontent.com") : () => false), base };
}

async function jsonArray(g: Getter, url: string): Promise<unknown[]> {
  const body = await g.get(url, "application/json");
  let j: unknown;
  try { j = JSON.parse(Buffer.from(body).toString("utf8")); } catch { throw new DistributionError("metadata-invalid", "metadata is not JSON"); }
  if (!Array.isArray(j)) throw new DistributionError("metadata-invalid", "releases response is not an array");
  return j;
}

const assetNames = (rel: Record<string, unknown>): string[] =>
  (Array.isArray(rel.assets) ? rel.assets : []).flatMap((a) => (isObj(a) && typeof a.name === "string" ? [a.name] : []));

/** 版付きの asset 名の判定。全対象 1 つ `<id>-<ver>.tgz`、対象ごと `<id>-<ver>-<target>.tgz`。 */
export function releaseAssetPlan(pluginId: string, version: string, names: string[]): { kind: "per-target"; assets: { name: string; target: string }[] } | { kind: "single"; name: string } | null {
  const pre = `${pluginId}-${version}-`, single = `${pluginId}-${version}.tgz`;
  const per = [...new Set(names)].flatMap((n) => {
    if (!n.startsWith(pre) || !n.endsWith(".tgz")) return [];
    const target = n.slice(pre.length, -4);
    return isTargetId(target) ? [{ name: n, target }] : [];
  });
  if (per.length > 0) return { kind: "per-target", assets: per };
  return names.includes(single) ? { kind: "single", name: single } : null;
}

async function listRelease(s: ReleaseSource, o: AcquireOptions & { pluginId?: string; maxPages?: number }): Promise<VersionListing> {
  const { g, base } = releaseGetter(s, o);
  const maxPages = o.maxPages ?? MAX_RELEASE_PAGES;
  const ok = new Set<string>(), skipped: SkippedVersion[] = [];
  let exhausted = false;
  for (let page = 1; page <= maxPages; page++) {
    const q = s.provider === "github" ? `per_page=${RELEASE_PAGE_SIZE}&page=${page}` : `limit=${RELEASE_PAGE_SIZE}&page=${page}`;
    const items = await jsonArray(g, new URL(`repos/${s.repo}/releases?${q}`, base).href);
    for (const rel of items) {
      if (!isObj(rel) || typeof rel.tag_name !== "string") { skipped.push({ version: "?", reason: "malformed release" }); continue; }
      const tag = rel.tag_name;
      if (!tag.startsWith(s.tagPrefix)) { skipped.push({ version: tag, reason: "tag does not have the source tagPrefix" }); continue; }
      const ver = tag.slice(s.tagPrefix.length);
      if (parseSemVer(ver) === null) { skipped.push({ version: tag, reason: "not a valid SemVer" }); continue; }
      if (rel.draft === true) { skipped.push({ version: ver, reason: "draft" }); continue; }
      if (rel.prerelease === true || !isStableVersion(ver)) { skipped.push({ version: ver, reason: "prerelease" }); continue; }
      if (o.pluginId !== undefined && releaseAssetPlan(o.pluginId, ver, assetNames(rel)) === null) { skipped.push({ version: ver, reason: "no versioned pack asset for the plugin" }); continue; }
      ok.add(ver);
    }
    if (items.length === 0) { exhausted = true; break; } // 実際の page size は server の上限で小さくなり得るので、空の page まで辿る
  }
  if (!exhausted) skipped.push({ version: "*", reason: `上限（${maxPages} ページ）で打ち切った。これより先の releases は見ていない` });
  return { versions: [...ok].sort((a, b) => cmp(b, a)), skipped };
}

// ---------- 候補の検証 ----------

export type DiscoverOptions = AcquireOptions & {
  tarLimits?: TarLimits;
  /** 一時 dir を作る親。必須（呼び手が自分の置き場の中を渡す。os.tmpdir() は使わない）。 */
  tmpRoot: string;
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

/** pack の bytes を一時 dir に展開し、manifest・契約・entrypoint を検証して manifest を返す。一時 dir は必ず消す。 */
async function verifyPack(bytes: Uint8Array, version: string, o: DiscoverOptions, where: string): Promise<PluginManifestV1> {
  const files = parseTgz(bytes, o.tarLimits ?? DEFAULT_TAR_LIMITS);
  const tmp = await mkdtemp(join(o.tmpRoot, "bantou-discover-"));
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
    if (m.version !== version) throw bad(`manifest version ${m.version} differs from the ${where} version ${version}`);
    if (!isCompatibleContract(m.contractVersion, o.supportedContractVersion ?? SUPPORTED_CONTRACT_VERSION)) throw bad(`contractVersion ${m.contractVersion} is incompatible`);
    try { if (!(await lstat(join(dir, ...m.entrypoint.path.split("/")))).isFile()) throw 0; }
    catch { throw bad(`entrypoint ${m.entrypoint.path} is not in the pack`); }
    return m;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const canon = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`
  : JSON.stringify(v) ?? "null";
/** 対象に依存しない manifest の部分（対象ごとの pack どうしで一致を要求する）。 */
const sharedPart = (m: PluginManifestV1) => ({
  pluginId: m.pluginId, version: m.version, contractVersion: m.contractVersion, entrypoint: m.entrypoint, capabilities: m.capabilities, models: m.models, settings: m.settings,
});

const draftOf = (m: PluginManifestV1, artifacts: CatalogArtifact[]): CatalogDraft => ({
  pluginId: m.pluginId, pluginVersion: m.version, contractVersion: m.contractVersion, artifacts, models: m.models, settings: m.settings, manifest: m,
});

/**
 * 版 `version` の成果物を取り、一時 dir に展開して manifest・契約・targets・entrypoint を検証する。
 * npm は 1 つの tarball が manifest の targets 全部を持つので、全 target に同じ artifactId・SHA-256 を返す。
 * Release は `<pluginId>-<version>.tgz`（全対象）か `<pluginId>-<version>-<target>.tgz`（対象ごと。あればこちらを優先）。
 */
export async function evaluateCandidate(source: PluginSource, version: string, o: DiscoverOptions): Promise<CatalogDraft> {
  const s = normalizeSource(source);
  if (!s.ok) throw new DistributionError("source-invalid", s.problems.join("; "));
  if (parseSemVer(version) === null) throw new DistributionError("version-mismatch", `${version} is not a valid SemVer`);
  if (typeof o.tmpRoot !== "string" || o.tmpRoot === "") throw new DistributionError("source-invalid", "tmpRoot is required (pass a directory inside your own area)");
  if (s.value.type === "release") return evaluateRelease(s.value, version, o);
  const src = s.value;
  const doc = await npmDoc(src, o);
  const v = isObj(doc.versions) && Object.hasOwn(doc.versions, version) ? doc.versions[version] : undefined;
  const tarball = isObj(v) && isObj(v.dist) && typeof v.dist.tarball === "string" ? v.dist.tarball : "";
  let artifactId: string;
  try { artifactId = decodeURIComponent(new URL(tarball).pathname.split("/").at(-1) ?? ""); } catch { throw new DistributionError("metadata-invalid", "dist.tarball is not a URL"); }
  if (!artifactId) throw new DistributionError("metadata-invalid", "dist.tarball has no file name");
  const got = await acquireNpm(src, version, artifactId, o); // sha512 integrity は acquire が照合する
  const m = await verifyPack(got.bytes, version, o, "registry");
  if (o.requireTarget !== undefined && !m.targets.includes(o.requireTarget)) throw bad(`manifest does not support target ${o.requireTarget}`);
  const sha256 = createHash("sha256").update(got.bytes).digest("hex");
  return draftOf(m, m.targets.map((target) => ({ target, artifactId, sha256 })));
}

async function evaluateRelease(s: ReleaseSource, version: string, o: DiscoverOptions): Promise<CatalogDraft> {
  if (o.pluginId === undefined) throw new DistributionError("source-invalid", "pluginId is required to find the release asset names");
  const { g, base } = releaseGetter(s, o);
  const tag = `${s.tagPrefix}${version}`;
  const rel = await g.json(new URL(`repos/${s.repo}/releases/tags/${encodeURIComponent(tag)}`, base).href);
  if (rel.tag_name !== tag) throw new DistributionError("version-mismatch", `release ${tag} not found`);
  if (rel.draft === true) throw new DistributionError("version-mismatch", `release ${tag} is a draft`);
  if (rel.prerelease === true) throw new DistributionError("version-mismatch", `release ${tag} is a prerelease`);
  const plan = releaseAssetPlan(o.pluginId, version, assetNames(rel));
  if (!plan) throw new DistributionError("no-artifact", `release ${tag} has no asset ${o.pluginId}-${version}.tgz or ${o.pluginId}-${version}-<target>.tgz`);
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  if (plan.kind === "single") {
    const got = await acquireRelease(s, version, plan.name, o);
    const m = await verifyPack(got.bytes, version, o, "release");
    if (o.requireTarget !== undefined && !m.targets.includes(o.requireTarget)) throw bad(`manifest does not support target ${o.requireTarget}`);
    return draftOf(m, m.targets.map((target) => ({ target, artifactId: plan.name, sha256: sha(got.bytes) })));
  }
  const artifacts: CatalogArtifact[] = [];
  let first: PluginManifestV1 | undefined, firstKey = "";
  for (const a of [...plan.assets].sort((x, y) => (x.target < y.target ? -1 : x.target > y.target ? 1 : 0))) {
    const got = await acquireRelease(s, version, a.name, o);
    const m = await verifyPack(got.bytes, version, o, "release");
    if (!m.targets.includes(a.target)) throw bad(`${a.name}: manifest does not list its target ${a.target}`);
    const key = canon(sharedPart(m));
    if (first && key !== firstKey) throw bad(`${a.name}: a target-independent part of the manifest (pluginId, version, contractVersion, entrypoint, capabilities, models, settings) differs from the other packs`);
    if (!first) { first = m; firstKey = key; }
    artifacts.push({ target: a.target, artifactId: a.name, sha256: sha(got.bytes) });
  }
  if (o.requireTarget !== undefined && !artifacts.some((x) => x.target === o.requireTarget)) throw bad(`release has no pack for target ${o.requireTarget}`);
  return draftOf(first!, artifacts);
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
