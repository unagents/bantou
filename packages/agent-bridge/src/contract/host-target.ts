import { readdirSync } from "node:fs";
import { isObj, isTargetId, targetId } from "./common.ts";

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
    if (!isTargetId(id)) throw new Error(`unsupported host target ${id}`);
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
  throw new Error("cannot determine the libc of this linux host (no glibc report, no ld-musl / ld-linux)");
}

