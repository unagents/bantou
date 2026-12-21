/** 配布物の索引（アーカイブの中の `bantou-distribution.json`、`schemaVersion: 1`）。browser でも読める。 */
import { type Problems, type Validated, done, obj, pluginId, rejectUnknown } from "./common.ts";
import { relativePathProblem } from "./manifest-v1.ts";

export const DISTRIBUTION_INDEX_FILE = "bantou-distribution.json";
export const DISTRIBUTION_INDEX_SCHEMA_VERSION = 1 as const;
export type DistributionPlugin = { pluginId: string; manifest: string };
export type DistributionIndexV1 = { schemaVersion: typeof DISTRIBUTION_INDEX_SCHEMA_VERSION; plugins: DistributionPlugin[] };

/** 検証と正規化（plugins は pluginId 順）。冪等。manifest はアーカイブ内の相対 path で、外へ出る path は不可。 */
export function validateDistributionIndexV1(input: unknown): Validated<DistributionIndexV1> {
  const p: Problems = [];
  const o = obj(input, "", p);
  if (!o) return done(null as never, p);
  rejectUnknown(o, ["schemaVersion", "plugins"], "", p);
  if (o.schemaVersion !== DISTRIBUTION_INDEX_SCHEMA_VERSION) p.push(`schemaVersion: unsupported (supported: ${DISTRIBUTION_INDEX_SCHEMA_VERSION})`);
  const plugins: DistributionPlugin[] = [];
  if (!Array.isArray(o.plugins) || o.plugins.length === 0) p.push("plugins: must be a non-empty array");
  else {
    const ids = new Set<string>();
    o.plugins.forEach((raw, i) => {
      const pp = `plugins[${i}]`;
      const x = obj(raw, pp, p);
      if (!x) return;
      rejectUnknown(x, ["pluginId", "manifest"], pp, p);
      const id = pluginId(x.pluginId, `${pp}.pluginId`, p) ?? "";
      if (id && ids.has(id)) p.push(`${pp}.pluginId: duplicate pluginId ${id}`);
      ids.add(id);
      const mp = relativePathProblem(x.manifest);
      if (mp) p.push(`${pp}.manifest: ${mp}`);
      plugins.push({ pluginId: id, manifest: typeof x.manifest === "string" ? x.manifest : "" });
    });
  }
  plugins.sort((a, b) => (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0));
  return done({ schemaVersion: DISTRIBUTION_INDEX_SCHEMA_VERSION, plugins }, p);
}
