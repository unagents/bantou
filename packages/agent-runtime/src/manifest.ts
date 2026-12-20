/** manifest V1 と catalog の型・検証。browser から読める（node の module を import しない）。 */
import { AgentRuntimeError } from "./errors.ts";

export const MANIFEST_SCHEMA_VERSION = 1 as const;
export type AgentTransport = "cli" | "sdk" | "native-sdk";

export type AgentCapabilities = {
  interactive: boolean;
  worker: boolean;
  resume: boolean;
  interrupt: boolean;
  approval: boolean;
  usage: boolean;
};

export const CATALOG_SCHEMA_VERSION = 1 as const;
/** id = 保存・選択に使う安定した識別子、value = provider に渡す値（`--model` など）。 */
export type CatalogModel = { id: string; label: string; value: string };
/** 選べるモデルの一覧（Issue #4）。recommendedModelId は models の id のどれか。 */
export type ModelCatalog = { schemaVersion: typeof CATALOG_SCHEMA_VERSION; recommendedModelId: string; models: CatalogModel[] };

export type AgentManifest = {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  id: string;
  label: string;
  transport: AgentTransport;
  capabilities: AgentCapabilities;
  /** null = モデル一覧を用意できない（JAI の SDK が無い等）。選ぶと `catalog_unavailable`。 */
  catalog: ModelCatalog | null;
};

const TRANSPORTS: readonly string[] = ["cli", "sdk", "native-sdk"];
const CAP_KEYS = ["interactive", "worker", "resume", "interrupt", "approval", "usage"] as const;
const ID_RE = /^[a-z][a-z0-9-]*$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (m: string): never => {
  throw new AgentRuntimeError("invalid_manifest", m);
};

const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

/** 検証した物の複製を freeze して返す（呼び出し側が後から書き換えられない）。own property だけを見る。 */
export function validateCatalog(c: unknown): ModelCatalog {
  if (!isObj(c)) return bad("catalog must be an object");
  if (own(c, "schemaVersion") !== CATALOG_SCHEMA_VERSION) return bad(`catalog.schemaVersion must be ${CATALOG_SCHEMA_VERSION}`);
  const models = own(c, "models");
  if (!Array.isArray(models)) return bad("catalog.models must be an array");
  const ids = new Set<string>();
  const copy: CatalogModel[] = [];
  for (const m of models) {
    if (!isObj(m)) return bad("catalog model needs id");
    const id = own(m, "id"), label = own(m, "label"), value = own(m, "value");
    if (typeof id !== "string" || !id.trim()) return bad("catalog model needs id");
    if (typeof label !== "string" || !label.trim()) return bad(`catalog model ${id}: label required`);
    if (typeof value !== "string" || !value.trim()) return bad(`catalog model ${id}: value required`);
    if (ids.has(id)) return bad(`catalog model id duplicated: ${id}`);
    ids.add(id);
    copy.push(Object.freeze({ id, label, value }));
  }
  const rec = own(c, "recommendedModelId");
  if (typeof rec !== "string" || !ids.has(rec)) return bad("catalog.recommendedModelId must be one of models");
  return Object.freeze({ schemaVersion: CATALOG_SCHEMA_VERSION, recommendedModelId: rec, models: Object.freeze(copy) as CatalogModel[] });
}

/** schemaVersion の不一致は `schema_version_mismatch`、他の形の誤りは `invalid_manifest`。返すのは複製を freeze した物。 */
export function validateManifest(m: unknown): AgentManifest {
  if (!isObj(m)) return bad("manifest must be an object");
  const id = own(m, "id");
  const sv = own(m, "schemaVersion");
  if (sv !== MANIFEST_SCHEMA_VERSION) {
    throw new AgentRuntimeError("schema_version_mismatch", `unsupported schemaVersion: ${String(sv)} (want ${MANIFEST_SCHEMA_VERSION})`, typeof id === "string" ? id : undefined);
  }
  if (typeof id !== "string" || !ID_RE.test(id)) return bad("id must match /^[a-z][a-z0-9-]*$/");
  const label = own(m, "label"), transport = own(m, "transport"), caps = own(m, "capabilities");
  if (typeof label !== "string" || !label) return bad("label required");
  if (typeof transport !== "string" || !TRANSPORTS.includes(transport)) return bad("transport must be cli | sdk | native-sdk");
  if (!isObj(caps)) return bad("capabilities required");
  const capCopy = {} as Record<(typeof CAP_KEYS)[number], boolean>;
  for (const k of CAP_KEYS) {
    const v = own(caps, k);
    if (typeof v !== "boolean") return bad(`capabilities.${k} must be boolean`);
    capCopy[k] = v;
  }
  const rawCat = own(m, "catalog");
  const catalog = rawCat === null ? null : validateCatalog(rawCat);
  return Object.freeze({ schemaVersion: MANIFEST_SCHEMA_VERSION, id, label, transport: transport as AgentTransport, capabilities: Object.freeze(capCopy), catalog });
}
