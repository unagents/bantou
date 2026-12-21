/** Center 実行カタログ V1（`schemaVersion: 1`）。browser でも読める。 */
import { type Problems, type Validated, canonicalJson, done, obj, pluginId, rejectUnknown, semver, targetIdField, bool, str } from "./common.ts";
import { type Execution, validateExecution } from "./execution.ts";
import { type PluginSource, normalizeSource } from "./source.ts";

export const CATALOG_V1_SCHEMA_VERSION = 1 as const;
export type CatalogArtifact = { target: string; artifactId: string; sha256: string };
export type CatalogPlugin = {
  pluginId: string;
  enabled: boolean;
  source: PluginSource;
  pluginVersion: string;
  artifacts: CatalogArtifact[];
  contractVersion: string;
  execution: Execution;
};
export type CatalogV1 = { schemaVersion: typeof CATALOG_V1_SCHEMA_VERSION; catalogId: string; revision: number; plugins: CatalogPlugin[] };

const SHA256_RE = /^[0-9a-fA-F]{64}$/;
const CATALOG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function validatePlugin(raw: unknown, path: string, p: Problems): CatalogPlugin | null {
  const o = obj(raw, path, p);
  if (!o) return null;
  rejectUnknown(o, ["pluginId", "enabled", "source", "pluginVersion", "artifacts", "contractVersion", "execution"], path, p);
  const id = pluginId(o.pluginId, `${path}.pluginId`, p) ?? "";
  const enabled = bool(o.enabled, `${path}.enabled`, p);
  const src = normalizeSource(o.source);
  if (!src.ok) for (const x of src.problems) p.push(`${path}.${x}`);
  const pluginVersion = semver(o.pluginVersion, `${path}.pluginVersion`, p) ?? "";
  const contractVersion = semver(o.contractVersion, `${path}.contractVersion`, p) ?? "";
  const artifacts: CatalogArtifact[] = [];
  if (!Array.isArray(o.artifacts) || o.artifacts.length === 0) p.push(`${path}.artifacts: must be a non-empty array`);
  else {
    const seen = new Set<string>();
    o.artifacts.forEach((a, i) => {
      const ap = `${path}.artifacts[${i}]`;
      const ao = obj(a, ap, p);
      if (!ao) return;
      rejectUnknown(ao, ["target", "artifactId", "sha256"], ap, p);
      const target = targetIdField(ao.target, `${ap}.target`, p) ?? "";
      if (target && seen.has(target)) p.push(`${ap}.target: duplicate target ${target}`);
      seen.add(target);
      const artifactId = str(ao.artifactId, `${ap}.artifactId`, p, 300);
      if (typeof ao.sha256 !== "string" || !SHA256_RE.test(ao.sha256)) p.push(`${ap}.sha256: must be 64 hex characters`);
      artifacts.push({ target, artifactId, sha256: String(ao.sha256).toLowerCase() });
    });
  }
  const ex = validateExecution(o.execution, `${path}.execution`);
  if (!ex.ok) p.push(...ex.problems);
  artifacts.sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
  return { pluginId: id, enabled, source: src.ok ? src.value : (null as never), pluginVersion, artifacts, contractVersion, execution: ex.ok ? ex.value : (null as never) };
}

/** 検証と正規化（plugins は pluginId 順、artifacts は target 順、sha256 は小文字）。冪等。 */
export function validateCatalogV1(input: unknown): Validated<CatalogV1> {
  const p: Problems = [];
  const o = obj(input, "", p);
  if (!o) return done(null as never, p);
  rejectUnknown(o, ["schemaVersion", "catalogId", "revision", "plugins"], "", p);
  if (o.schemaVersion !== CATALOG_V1_SCHEMA_VERSION) p.push(`schemaVersion: unsupported (supported: ${CATALOG_V1_SCHEMA_VERSION})`);
  if (typeof o.catalogId !== "string" || !CATALOG_ID_RE.test(o.catalogId)) p.push("catalogId: invalid");
  if (typeof o.revision !== "number" || !Number.isSafeInteger(o.revision) || o.revision < 1) p.push("revision: must be an integer >= 1");
  const plugins: CatalogPlugin[] = [];
  if (!Array.isArray(o.plugins)) p.push("plugins: must be an array");
  else {
    const seen = new Set<string>();
    o.plugins.forEach((raw, i) => {
      const pl = validatePlugin(raw, `plugins[${i}]`, p);
      if (!pl) return;
      if (pl.pluginId && seen.has(pl.pluginId)) p.push(`plugins[${i}].pluginId: duplicate pluginId ${pl.pluginId}`);
      seen.add(pl.pluginId);
      plugins.push(pl);
    });
  }
  plugins.sort((a, b) => (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0));
  return done({ schemaVersion: CATALOG_V1_SCHEMA_VERSION, catalogId: o.catalogId as string, revision: o.revision as number, plugins }, p);
}

/** revision を除いた内容の正準形。 */
const content = (c: CatalogV1): string => canonicalJson({ ...c, revision: 0 });

/** 内容（revision 以外）が同じか。入力は検証・正規化済み。 */
export const catalogContentEquals = (a: CatalogV1, b: CatalogV1): boolean => a.catalogId === b.catalogId && content(a) === content(b);

/** 次の revision。内容が同じなら増やさない、変われば +1。`next.revision` は無視する。 */
export function nextCatalogRevision(current: CatalogV1, next: CatalogV1): number {
  return catalogContentEquals(current, next) ? current.revision : current.revision + 1;
}

export type RevisionCheck = "same" | "advanced" | "regressed" | "catalog-id-changed" | "conflict";

/** 受け取ったカタログの revision を、保持中のものと比べる。regressed / conflict（同じ revision で内容が違う）/ catalog-id-changed は適用しない。 */
export function checkRevision(known: { catalogId: string; revision: number }, incoming: CatalogV1, knownCatalog?: CatalogV1): RevisionCheck {
  if (incoming.catalogId !== known.catalogId) return "catalog-id-changed";
  if (incoming.revision < known.revision) return "regressed";
  if (incoming.revision === known.revision) return knownCatalog && !catalogContentEquals(knownCatalog, incoming) ? "conflict" : "same";
  return "advanced";
}
