/** 取得 → SHA-256 照合 → 安全に展開 → manifest 検証。install（依存取得）・script 実行はしない。 */
import { createHash, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, rm } from "node:fs/promises";
import { type CatalogPlugin } from "../contract/catalog-v1.ts";
import { isCompatibleContract } from "../contract/common.ts";
import { type PluginManifestV1, validateManifestV1 } from "../contract/manifest-v1.ts";
import { type AcquireOptions, acquireArtifact } from "./acquire.ts";
import { DistributionError } from "./errors.ts";
import { DEFAULT_TAR_LIMITS, type TarFile, type TarLimits, parseTgz, writeFiles } from "./tar.ts";

/** pack の root に置く manifest の file 名。 */
export const PACK_MANIFEST_FILE = "bantou-plugin.json";

export type InstallResult = { dir: string; manifest: PluginManifestV1; sha256: string; files: string[] };

export function verifySha256(bytes: Uint8Array, expectedHex: string): string {
  const got = createHash("sha256").update(bytes).digest();
  const want = Buffer.from(expectedHex, "hex");
  if (want.length !== 32 || !timingSafeEqual(got, want)) throw new DistributionError("sha256-mismatch", "artifact SHA-256 does not match the catalog");
  return got.toString("hex");
}

/** 展開した file 群の manifest を契約と catalog 項目で検証する。 */
export function checkPack(files: TarFile[], plugin: CatalogPlugin, target: string): PluginManifestV1 {
  const mf = files.find((f) => f.path === PACK_MANIFEST_FILE);
  if (!mf) throw new DistributionError("manifest-invalid", `${PACK_MANIFEST_FILE} is missing from the pack`);
  let j: unknown;
  try { j = JSON.parse(Buffer.from(mf.data).toString("utf8")); } catch { throw new DistributionError("manifest-invalid", "manifest is not JSON"); }
  const v = validateManifestV1(j);
  if (!v.ok) throw new DistributionError("manifest-invalid", v.problems.slice(0, 5).join("; "));
  const m = v.value;
  if (m.pluginId !== plugin.pluginId) throw new DistributionError("manifest-invalid", `pluginId ${m.pluginId} differs from the catalog (${plugin.pluginId})`);
  if (m.version !== plugin.pluginVersion) throw new DistributionError("manifest-invalid", `version ${m.version} differs from the catalog (${plugin.pluginVersion})`);
  if (!m.targets.includes(target)) throw new DistributionError("manifest-invalid", `manifest does not support target ${target}`);
  if (!isCompatibleContract(m.contractVersion) || !isCompatibleContract(plugin.contractVersion, m.contractVersion)) throw new DistributionError("manifest-invalid", "contractVersion is incompatible");
  if (!files.some((f) => f.path === m.entrypoint.path)) throw new DistributionError("manifest-invalid", `entrypoint ${m.entrypoint.path} is not in the pack`);
  return m;
}

export type InstallOptions = AcquireOptions & { tarLimits?: TarLimits };

/**
 * `destDir`（存在しない dir）へ展開する。どこかで失敗したら destDir を残さない。
 * 版別キャッシュ・原子的な公開・実行子は呼び出し側（後の作業）。
 */
export async function fetchAndExpand(plugin: CatalogPlugin, target: string, destDir: string, o: InstallOptions): Promise<InstallResult> {
  const art = plugin.artifacts.find((a) => a.target === target);
  if (!art) throw new DistributionError("no-artifact", `no artifact for target ${target}`);
  const got = await acquireArtifact(plugin, target, o);
  const sha256 = verifySha256(got.bytes, art.sha256);
  const files = parseTgz(got.bytes, o.tarLimits ?? DEFAULT_TAR_LIMITS);
  const manifest = checkPack(files, plugin, target);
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
    throw new DistributionError("archive-invalid", `cannot write the pack: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
  }
  return { dir: destDir, manifest, sha256, files: files.map((f) => f.path).sort() };
}
