/** 版一覧 JSON（`schemaVersion: 1`）。製品に依存しない。browser でも読める。 */
import { type Problems, type Validated, done, obj, pluginId, rejectUnknown, semver, sha256Field, targetIdField } from "./common.ts";
import { httpsUrlProblem, normalizeHttpsUrl } from "./source.ts";
import { relativePathProblem } from "./manifest-v1.ts";

export const VERSIONS_LIST_SCHEMA_VERSION = 1 as const;
/** アーカイブの参照 = 一覧からの相対 path か https の URL。 */
export type VersionArchive = { target: string; ref: string; sha256: string };
export type VersionEntry = { version: string; pluginIds: string[]; archives: VersionArchive[] };
export type VersionsListV1 = { schemaVersion: typeof VERSIONS_LIST_SCHEMA_VERSION; versions: VersionEntry[] };

/** アーカイブの参照を検証する（https の URL か、パック外へ出ない相対 path）。正規形を返す。 */
export function archiveRefField(v: unknown, path: string, p: Problems): string {
  if (typeof v === "string" && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(v)) {
    const pr = httpsUrlProblem(v);
    if (pr) {
      p.push(`${path}: ${pr}`);
      return "";
    }
    return normalizeHttpsUrl(v);
  }
  const pr = relativePathProblem(v);
  if (pr) {
    p.push(`${path}: ${pr}`);
    return "";
  }
  return v as string;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 検証と正規化（versions は version 順、pluginIds・archives は整列、sha256 は小文字）。冪等。 */
export function validateVersionsListV1(input: unknown): Validated<VersionsListV1> {
  const p: Problems = [];
  const o = obj(input, "", p);
  if (!o) return done(null as never, p);
  rejectUnknown(o, ["schemaVersion", "versions"], "", p);
  if (o.schemaVersion !== VERSIONS_LIST_SCHEMA_VERSION) p.push(`schemaVersion: unsupported (supported: ${VERSIONS_LIST_SCHEMA_VERSION})`);
  const versions: VersionEntry[] = [];
  if (!Array.isArray(o.versions)) p.push("versions: must be an array");
  else {
    const seen = new Set<string>();
    o.versions.forEach((raw, i) => {
      const vp = `versions[${i}]`;
      const v = obj(raw, vp, p);
      if (!v) return;
      rejectUnknown(v, ["version", "pluginIds", "archives"], vp, p);
      const version = semver(v.version, `${vp}.version`, p) ?? "";
      if (version && seen.has(version)) p.push(`${vp}.version: duplicate version ${version}`);
      seen.add(version);
      const ids: string[] = [];
      if (!Array.isArray(v.pluginIds) || v.pluginIds.length === 0) p.push(`${vp}.pluginIds: must be a non-empty array`);
      else v.pluginIds.forEach((x, j) => {
        const id = pluginId(x, `${vp}.pluginIds[${j}]`, p);
        if (id === null) return;
        if (ids.includes(id)) p.push(`${vp}.pluginIds[${j}]: duplicate pluginId ${id}`);
        else ids.push(id);
      });
      const archives: VersionArchive[] = [];
      if (!Array.isArray(v.archives) || v.archives.length === 0) p.push(`${vp}.archives: must be a non-empty array`);
      else {
        const targets = new Set<string>();
        v.archives.forEach((a, j) => {
          const ap = `${vp}.archives[${j}]`;
          const ao = obj(a, ap, p);
          if (!ao) return;
          rejectUnknown(ao, ["target", "ref", "sha256"], ap, p);
          const target = targetIdField(ao.target, `${ap}.target`, p) ?? "";
          if (target && targets.has(target)) p.push(`${ap}.target: duplicate target ${target}`);
          targets.add(target);
          archives.push({ target, ref: archiveRefField(ao.ref, `${ap}.ref`, p), sha256: sha256Field(ao.sha256, `${ap}.sha256`, p) });
        });
      }
      archives.sort((a, b) => cmp(a.target, b.target));
      versions.push({ version, pluginIds: ids.sort(), archives });
    });
  }
  versions.sort((a, b) => cmp(a.version, b.version));
  return done({ schemaVersion: VERSIONS_LIST_SCHEMA_VERSION, versions }, p);
}
