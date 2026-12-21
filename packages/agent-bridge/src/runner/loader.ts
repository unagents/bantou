/**
 * ローダー（#82）。VersionCache が検証した dir と manifest だけから、起動の計画を作る。
 * entrypoint は dir の中の通常 file で、symlink で外へ出ない事を、ここ（起動の直前に呼ぶ）で確かめる。
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { type CatalogPlugin, type Execution, type PluginManifestV1, ENTRYPOINT_KINDS, relativePathProblem, validateManifestV1 } from "../contract/index.ts";
import { type VersionCache, READY_MARKER_FILE } from "../distribution/index.ts";
import { PACK_MANIFEST_FILE } from "../distribution/install.ts";

export type LaunchPlan = {
  dir: string;
  manifest: PluginManifestV1;
  kind: PluginManifestV1["entrypoint"]["kind"];
  /** realpath 済みの entrypoint の絶対 path（dir の中）。 */
  entry: string;
  execution: Execution;
  pluginId: string;
  version: string;
};
export type LoadFailureCode = "not-prepared" | "manifest-invalid" | "manifest-mismatch" | "entrypoint-invalid" | "kind-unsupported" | "runtime-unsupported";
export type LoadResult = { ok: true; plan: LaunchPlan } | { ok: false; code: LoadFailureCode; reason: string };

const no = (code: LoadFailureCode, reason: string): LoadResult => ({ ok: false, code, reason });

export function planLaunch(cache: VersionCache, plugin: CatalogPlugin, target: string, runtime: "node" | "bun"): LoadResult {
  const dir = cache.resolve(plugin.pluginId, plugin.pluginVersion, target);
  if (!dir) return no("not-prepared", `${plugin.pluginId}@${plugin.pluginVersion} (${target}) is not prepared in the version cache`);
  let manifest: PluginManifestV1;
  let markerSha: string;
  try {
    if (!lstatSync(join(dir, PACK_MANIFEST_FILE)).isFile()) return no("manifest-invalid", "manifest is not a regular file");
    const v = validateManifestV1(JSON.parse(readFileSync(join(dir, PACK_MANIFEST_FILE), "utf8")));
    if (!v.ok) return no("manifest-invalid", v.problems.join("; "));
    manifest = v.value;
    markerSha = JSON.parse(readFileSync(join(dir, READY_MARKER_FILE), "utf8")).sha256;
  } catch (e) { return no("manifest-invalid", `cannot read the pack manifest: ${(e as Error).message}`); }

  const art = plugin.artifacts.find((a) => a.target === target);
  if (!art || art.sha256.toLowerCase() !== markerSha) return no("manifest-mismatch", "the verified pack does not match the catalog artifact SHA-256");
  if (manifest.pluginId !== plugin.pluginId || manifest.version !== plugin.pluginVersion || manifest.contractVersion !== plugin.contractVersion || !manifest.targets.includes(target))
    return no("manifest-mismatch", "the pack manifest does not match the catalog entry (pluginId / version / contractVersion / target)");
  if (!manifest.runtimes.some((r) => r.name === runtime && rangeOk(r.range))) return no("runtime-unsupported", `the plugin does not support the ${runtime} runtime in this version`);

  const { path, kind } = manifest.entrypoint;
  if (!(ENTRYPOINT_KINDS as readonly string[]).includes(kind)) return no("kind-unsupported", `unknown entrypoint kind: ${String(kind)}`);
  const p = relativePathProblem(path);
  if (p) return no("entrypoint-invalid", `entrypoint ${p}`);
  let entry: string;
  try {
    const realDir = realpathSync(dir);
    entry = realpathSync(join(dir, path));
    if (entry !== join(realDir, path)) return no("entrypoint-invalid", "entrypoint goes through a symlink");
    if (!entry.startsWith(realDir + sep) || !lstatSync(entry).isFile()) return no("entrypoint-invalid", "entrypoint is not a regular file inside the pack");
  } catch { return no("entrypoint-invalid", "entrypoint does not exist"); }
  return { ok: true, plan: { dir, manifest, kind, entry, execution: plugin.execution, pluginId: plugin.pluginId, version: plugin.pluginVersion } };
}

/** `>=N[.M]` だけ実際に比べる。他の形は受け入れる（取得の時に検証済み）。 */
function rangeOk(range: string): boolean {
  const m = /^>=\s*(\d+)(?:\.(\d+))?/.exec(range);
  if (!m) return true;
  const have = ((globalThis as { Bun?: { version: string } }).Bun?.version ?? process.versions.node).split(".").map(Number);
  const want = [Number(m[1]), Number(m[2] ?? 0)];
  return have[0]! > want[0]! || (have[0] === want[0] && (have[1] ?? 0) >= want[1]!);
}
