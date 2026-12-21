/**
 * 配布元（HTTPS の版一覧 JSON）の新版の検知と候補の検証（#82・#83 の土台）。
 * 版の一覧 → 新しい安定版から順に evaluateCandidate → 最初に通った版を返す。通らなければ現行を維持する。
 * 採用（マスタ更新）・先取り（キャッシュ配置）はここでは行わない。コードは実行しない。
 */
import { readdirSync } from "node:fs";
import {
  type CatalogArtifact, type PluginManifestV1, type PluginSource, type VersionEntry, type VersionsListV1,
  SUPPORTED_CONTRACT_VERSION, isObj, isStableVersion, isTargetId, normalizeSource, parseSemVer, targetId,
} from "@agent-hand/bantou-agent-plugin-contract";
import { type AcquireOptions, fetchVersionsList } from "./acquire.ts";
import { DistributionError } from "./errors.ts";
import { fetchAndCheck } from "./install.ts";
import { DEFAULT_TAR_LIMITS, type TarLimits } from "./tar.ts";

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

export type ListOptions = AcquireOptions & {
  /** 指定があれば、その pluginId を含む版だけ。 */
  pluginId?: string;
  /** 指定があれば、その対象のアーカイブがある版だけ。 */
  requireTarget?: string;
};

function srcUrl(source: PluginSource): string {
  const s = normalizeSource(source);
  if (!s.ok) throw new DistributionError("source-invalid", s.problems.join("; "));
  return s.value.url;
}

function pick(list: VersionsListV1, o: ListOptions): { entries: VersionEntry[]; skipped: SkippedVersion[] } {
  const entries: VersionEntry[] = [], skipped: SkippedVersion[] = [];
  for (const e of list.versions) {
    if (!isStableVersion(e.version)) { skipped.push({ version: e.version, reason: "prerelease" }); continue; }
    if (o.pluginId !== undefined && !e.pluginIds.includes(o.pluginId)) { skipped.push({ version: e.version, reason: `does not include ${o.pluginId}` }); continue; }
    if (o.requireTarget !== undefined && !e.archives.some((a) => a.target === o.requireTarget)) { skipped.push({ version: e.version, reason: `no archive for target ${o.requireTarget}` }); continue; }
    entries.push(e);
  }
  entries.sort((a, b) => cmp(b.version, a.version));
  return { entries, skipped };
}

/** 版一覧 JSON から安定版（新しい順）。prerelease・pluginId / 対象が合わない版は skipped。契約の互換は候補の検証（manifest）で見る。 */
export async function listVersions(source: PluginSource, o: ListOptions): Promise<VersionListing> {
  const list = await fetchVersionsList(srcUrl(source), o);
  const { entries, skipped } = pick(list, o);
  return { versions: entries.map((e) => e.version), skipped };
}

// ---------- 候補の検証 ----------

export type DiscoverOptions = ListOptions & {
  tarLimits?: TarLimits;
  /** 互換の基準（既定 SUPPORTED_CONTRACT_VERSION）。 */
  supportedContractVersion?: string;
};

/** カタログ項目の下書き（採用は Center、先取りは Server が後で行う）。pluginId ごと。同じアーカイブの成果物を共有する。 */
export type CatalogDraft = {
  pluginId: string;
  pluginVersion: string;
  contractVersion: string;
  /** archive は版一覧に書かれた参照（相対は版一覧から）。 */
  artifacts: CatalogArtifact[];
  models: PluginManifestV1["models"];
  settings: PluginManifestV1["settings"];
  manifest: PluginManifestV1;
};

const bad = (m: string) => new DistributionError("manifest-invalid", m);

const canon = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`
  : JSON.stringify(v) ?? "null";
/** 対象に依存しない manifest の部分（対象ごとのアーカイブどうしで一致を要求する）。 */
const sharedPart = (m: PluginManifestV1) => ({
  pluginId: m.pluginId, version: m.version, contractVersion: m.contractVersion, entrypoint: m.entrypoint, capabilities: m.capabilities, models: m.models, settings: m.settings,
});

async function evaluateEntry(url: string, e: VersionEntry, o: DiscoverOptions): Promise<CatalogDraft[]> {
  const perId = new Map<string, { manifest: PluginManifestV1; artifacts: CatalogArtifact[]; key: string }>();
  for (const id of e.pluginIds) perId.set(id, { manifest: undefined as never, artifacts: [], key: "" });
  for (const a of e.archives) {
    const { plugins } = await fetchAndCheck(url, a.ref, a.sha256, { ...o, tarLimits: o.tarLimits ?? DEFAULT_TAR_LIMITS });
    for (const [id, slot] of perId) {
      const p = plugins.find((x) => x.pluginId === id);
      if (!p) throw bad(`archive ${a.ref} does not contain ${id}`);
      const m = p.manifest;
      if (m.version !== e.version) throw bad(`${id}: manifest version ${m.version} differs from the list version ${e.version}`);
      if (!m.targets.includes(a.target)) throw bad(`${id}: manifest does not list the archive target ${a.target}`);
      const key = canon(sharedPart(m));
      if (slot.manifest && key !== slot.key) throw bad(`${id}: a target-independent part of the manifest differs between the archives`);
      if (!slot.manifest) { slot.manifest = m; slot.key = key; }
      slot.artifacts.push({ target: a.target, archive: a.ref, sha256: a.sha256 });
    }
  }
  return [...perId].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([id, s]) => ({
    pluginId: id, pluginVersion: s.manifest.version, contractVersion: s.manifest.contractVersion, artifacts: s.artifacts,
    models: s.manifest.models, settings: s.manifest.settings, manifest: s.manifest,
  }));
}

/**
 * 版 `version` の全アーカイブを取って SHA-256 を照合し、索引・各 manifest・契約・targets・entrypoint を検証する。
 * 展開（書き込み）も実行もしない。版の項目の pluginId ごとに下書きを返す（o.pluginId があればその 1 つ）。
 */
export async function evaluateCandidate(source: PluginSource, version: string, o: DiscoverOptions): Promise<CatalogDraft[]> {
  const url = srcUrl(source);
  if (parseSemVer(version) === null) throw new DistributionError("version-mismatch", `${version} is not a valid SemVer`);
  return evaluateIn(url, await fetchVersionsList(url, o), version, o);
}

async function evaluateIn(url: string, list: VersionsListV1, version: string, o: DiscoverOptions): Promise<CatalogDraft[]> {
  const e = list.versions.find((x) => x.version === version);
  if (!e) throw new DistributionError("version-mismatch", `version ${version} is not in the versions list`);
  if (!isStableVersion(version)) throw new DistributionError("version-mismatch", `${version} is a prerelease`);
  if (o.pluginId !== undefined && !e.pluginIds.includes(o.pluginId)) throw new DistributionError("version-mismatch", `${version} does not include ${o.pluginId}`);
  if (o.requireTarget !== undefined && !e.archives.some((a) => a.target === o.requireTarget)) throw bad(`no archive for target ${o.requireTarget}`);
  const drafts = await evaluateEntry(url, e, { ...o, supportedContractVersion: o.supportedContractVersion ?? SUPPORTED_CONTRACT_VERSION });
  return o.pluginId === undefined ? drafts : drafts.filter((d) => d.pluginId === o.pluginId);
}

// ---------- 選び ----------

export type Rejection = { version: string; code: string; reason: string };
export type DiscoverResult =
  | { status: "found"; version: string; drafts: CatalogDraft[]; rejected: Rejection[] }
  /** 今の採用版より新しい安定版が無い。 */
  | { status: "up-to-date"; skipped: SkippedVersion[] }
  /** 一覧が取れない／全候補が通らない。現行の採用版を維持する。 */
  | { status: "keep-current"; rejected: Rejection[] };

const why = (e: unknown): { code: string; reason: string } =>
  e instanceof DistributionError ? { code: e.code, reason: e.message } : { code: "error", reason: e instanceof Error ? e.message : String(e) };

/** current（今の採用版）より新しい安定版を新しい順に evaluateCandidate し、最初に通った版を返す。 */
export async function selectNewerStable(source: PluginSource, current: string, o: DiscoverOptions): Promise<DiscoverResult> {
  if (parseSemVer(current) === null) return { status: "keep-current", rejected: [{ version: current, code: "version-mismatch", reason: "current version is not a valid SemVer" }] };
  let url: string, list: VersionsListV1, entries: VersionEntry[], skipped: SkippedVersion[];
  try {
    url = srcUrl(source);
    list = await fetchVersionsList(url, o);
    ({ entries, skipped } = pick(list, o));
  } catch (e) { return { status: "keep-current", rejected: [{ version: "*", ...why(e) }] }; }
  const newer = entries.filter((e) => cmp(e.version, current) > 0);
  if (newer.length === 0) return { status: "up-to-date", skipped };
  const rejected: Rejection[] = [];
  for (const e of newer) {
    try { return { status: "found", version: e.version, drafts: await evaluateIn(url, list, e.version, o), rejected }; }
    catch (err) { rejected.push({ version: e.version, ...why(err) }); }
  }
  return { status: "keep-current", rejected };
}
