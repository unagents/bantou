/** アーカイブの検証（SHA-256・安全な展開・索引と manifest）と、版別 dir への展開。install（依存取得）・script 実行はしない。 */
import { createHash, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, rm } from "node:fs/promises";
import {
  DISTRIBUTION_INDEX_FILE, type PluginManifestV1, isCompatibleContract, SUPPORTED_CONTRACT_VERSION, validateDistributionIndexV1, validateManifestV1,
} from "@agent-hand/bantou-agent-plugin-contract";
import { type AcquireOptions, acquireArchive } from "./acquire.ts";
import { DistributionError } from "./errors.ts";
import { DEFAULT_TAR_LIMITS, type TarFile, type TarLimits, parseTgz, writeFiles } from "./tar.ts";

/** アーカイブ内の 1 つの plugin（索引の項目と、その manifest）。 */
export type PackPlugin = { pluginId: string; manifestPath: string; manifest: PluginManifestV1 };
export type InstallResult = { dir: string; plugins: PackPlugin[]; sha256: string; files: string[] };

export function verifySha256(bytes: Uint8Array, expectedHex: string): string {
  const got = createHash("sha256").update(bytes).digest();
  const want = Buffer.from(expectedHex, "hex");
  if (want.length !== 32 || !timingSafeEqual(got, want)) throw new DistributionError("sha256-mismatch", "archive SHA-256 does not match the expected value");
  return got.toString("hex");
}

const bad = (m: string) => new DistributionError("manifest-invalid", m);
const parseJson = (f: TarFile, what: string): unknown => {
  try { return JSON.parse(Buffer.from(f.data).toString("utf8")); } catch { throw bad(`${what} is not JSON`); }
};

/** 展開した file 群の索引と各 manifest を検証する（コードは実行しない）。 */
export function checkPack(files: TarFile[], supportedContractVersion: string = SUPPORTED_CONTRACT_VERSION): PackPlugin[] {
  const idx = files.find((f) => f.path === DISTRIBUTION_INDEX_FILE);
  if (!idx) throw bad(`${DISTRIBUTION_INDEX_FILE} is missing from the archive`);
  const iv = validateDistributionIndexV1(parseJson(idx, DISTRIBUTION_INDEX_FILE));
  if (!iv.ok) throw bad(`${DISTRIBUTION_INDEX_FILE}: ${iv.problems.slice(0, 5).join("; ")}`);
  const out: PackPlugin[] = [];
  for (const p of iv.value.plugins) {
    const mf = files.find((f) => f.path === p.manifest);
    if (!mf) throw bad(`manifest ${p.manifest} for ${p.pluginId} is not in the archive`);
    const mv = validateManifestV1(parseJson(mf, p.manifest));
    if (!mv.ok) throw bad(`${p.manifest}: ${mv.problems.slice(0, 5).join("; ")}`);
    const m = mv.value;
    if (m.pluginId !== p.pluginId) throw bad(`manifest ${p.manifest} has pluginId ${m.pluginId}, the index says ${p.pluginId}`);
    if (!isCompatibleContract(m.contractVersion, supportedContractVersion)) throw bad(`${p.pluginId}: contractVersion ${m.contractVersion} is incompatible`);
    if (!files.some((f) => f.path === m.entrypoint.path)) throw bad(`${p.pluginId}: entrypoint ${m.entrypoint.path} is not in the archive`);
    out.push({ pluginId: p.pluginId, manifestPath: p.manifest, manifest: m });
  }
  return out;
}

export type InstallOptions = AcquireOptions & { tarLimits?: TarLimits; supportedContractVersion?: string };

/** 取得 → SHA-256 照合 → 安全に解析 → 索引・manifest 検証。ここまでは何も書かない。 */
export async function fetchAndCheck(listUrl: string, ref: string, sha256: string, o: InstallOptions): Promise<{ files: TarFile[]; plugins: PackPlugin[]; sha256: string }> {
  const got = await acquireArchive(listUrl, ref, o);
  const digest = verifySha256(got.bytes, sha256);
  const files = parseTgz(got.bytes, o.tarLimits ?? DEFAULT_TAR_LIMITS);
  return { files, plugins: checkPack(files, o.supportedContractVersion), sha256: digest };
}

/**
 * `destDir`（存在しない dir）へ展開する。どこかで失敗したら destDir を残さない。
 * ダイジェスト別の置き場・原子的な公開は VersionCache。
 */
export async function fetchAndExpand(listUrl: string, ref: string, sha256: string, destDir: string, o: InstallOptions): Promise<InstallResult> {
  const { files, plugins, sha256: digest } = await fetchAndCheck(listUrl, ref, sha256, o);
  // destDir が既に在れば失敗（消さない）。消すのは自分の mkdir が成功した時だけ。
  try { await lstat(destDir); throw new DistributionError("archive-invalid", "destination already exists"); }
  catch (e) {
    if (e instanceof DistributionError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new DistributionError("archive-invalid", `cannot inspect the destination: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
  }
  try { await mkdir(destDir, { recursive: false }); }
  catch (e) { throw new DistributionError("archive-invalid", `cannot create the destination: ${(e as NodeJS.ErrnoException).code ?? "error"}`); }
  try {
    await writeFiles(destDir, files, { createDest: false });
  } catch (e) {
    await rm(destDir, { recursive: true, force: true });
    throw new DistributionError("archive-invalid", `cannot write the archive: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
  }
  return { dir: destDir, plugins, sha256: digest, files: files.map((f) => f.path).sort() };
}
