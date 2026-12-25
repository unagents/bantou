/**
 * claude の initialize の答えの `models` から catalog を作る（#160）。
 *
 * - 取得元は claude 本体（stream の control の initialize）。実測（claude 2.1.357）の行は
 *   `{ value, resolvedModel, displayName, description, overflow?, ... }`。`value` は `--model` に渡せる値（alias か full name）。
 * - catalog の行は id = value、label = displayName（無ければ value）、value = value。
 * - 並びは取得元の順。固定の catalog（models.json）の行で取得元に無い物は後ろへ残す（保存済みの id を壊さない）。
 * - 固定の行と id・value の片方だけが重なる取得元の行は捨てる（固定を優先。保存済みの id の指す値を変えない）。
 * - `recommendedModelId` は固定のまま（新しい定義の既定を黙って変えない）。
 * - 決まりに合わない行・重複は理由を logger へ出して捨てる。何が来ても投げない。使える行が 0 なら固定をそのまま返す。
 */
import { catalogEntryProblem, validateCatalog, type CatalogModel, type ModelCatalog } from "../../runtime/manifest.ts";
import { claudeCatalog } from "./catalog.ts";

export type ClaudeModelListLogger = { warn(message: string): void };

/** log に出す値（決まりの外の文字は ? にし、長さを切る）。 */
const safe = (v: unknown): string => (typeof v === "string" ? v.replace(/[^A-Za-z0-9._\[\]-]/g, "?").slice(0, 60) : typeof v);

/** initialize の `models` を 1 行ずつ検め、catalog の行にする（取得元の順）。 */
export function claudeModelsFromInitialize(models: unknown, logger?: ClaudeModelListLogger): CatalogModel[] {
  const drop = (why: string) => logger?.warn(`claude models: dropped row: ${why}`);
  if (!Array.isArray(models)) {
    drop("models is not an array");
    return [];
  }
  const out: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const row of models as unknown[]) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) { drop("row is not an object"); continue; }
    const r = row as Record<string, unknown>;
    const value = r.value;
    const label = typeof r.displayName === "string" && r.displayName.trim() ? r.displayName.trim() : value;
    const why = catalogEntryProblem(value, label, value);
    if (why) { drop(`${why} (value ${safe(value)})`); continue; }
    const v = value as string;
    if (seen.has(v)) { drop(`duplicate value (value ${safe(v)})`); continue; }
    seen.add(v);
    out.push({ id: v, label: label as string, value: v });
  }
  return out;
}

/**
 * 取得元の行と固定の catalog を合わせる。返す物は必ず `validateCatalog` を通る。
 * `fromSource` は取得元の行を 1 行でも使えたか（false = 固定だけ）。
 */
export function claudeCatalogFromInitialize(
  models: unknown,
  opts: { fixed?: ModelCatalog; logger?: ClaudeModelListLogger } = {},
): { catalog: ModelCatalog; fromSource: boolean } {
  const fixed = opts.fixed ?? claudeCatalog;
  const live = claudeModelsFromInitialize(models, opts.logger);
  const byId = new Map(fixed.models.map((m) => [m.id, m]));
  const byValue = new Map(fixed.models.map((m) => [m.value, m]));
  const taken = new Set<string>();
  const rows: CatalogModel[] = [];
  for (const m of live) {
    const fi = byId.get(m.id);
    const fv = byValue.get(m.value);
    if (fi || fv) {
      if (fi !== fv) {
        opts.logger?.warn(`claude models: dropped row: id or value collides with a fixed model (value ${safe(m.value)})`);
        continue;
      }
      taken.add(m.id);
    }
    rows.push(m);
  }
  if (rows.length === 0) return { catalog: fixed, fromSource: false };
  const rest = fixed.models.filter((m) => !taken.has(m.id)).map((m) => ({ id: m.id, label: m.label, value: m.value }));
  return { catalog: validateCatalog({ schemaVersion: fixed.schemaVersion, recommendedModelId: fixed.recommendedModelId, models: [...rows, ...rest] }), fromSource: true };
}
