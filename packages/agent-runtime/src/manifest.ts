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

export function validateCatalog(c: unknown): ModelCatalog {
  if (!isObj(c)) return bad("catalog must be an object");
  if (c.schemaVersion !== CATALOG_SCHEMA_VERSION) return bad(`catalog.schemaVersion must be ${CATALOG_SCHEMA_VERSION}`);
  if (!Array.isArray(c.models)) return bad("catalog.models must be an array");
  const ids = new Set<string>();
  for (const m of c.models) {
    if (!isObj(m) || typeof m.id !== "string" || !m.id.trim()) return bad("catalog model needs id");
    if (typeof m.label !== "string" || !m.label.trim()) return bad(`catalog model ${m.id}: label required`);
    if (typeof m.value !== "string" || !m.value.trim()) return bad(`catalog model ${m.id}: value required`);
    if (ids.has(m.id)) return bad(`catalog model id duplicated: ${m.id}`);
    ids.add(m.id);
  }
  if (typeof c.recommendedModelId !== "string" || !ids.has(c.recommendedModelId)) return bad("catalog.recommendedModelId must be one of models");
  return c as ModelCatalog;
}

/** schemaVersion の不一致は `schema_version_mismatch`、他の形の誤りは `invalid_manifest`。 */
export function validateManifest(m: unknown): AgentManifest {
  if (!isObj(m)) return bad("manifest must be an object");
  if (m.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new AgentRuntimeError("schema_version_mismatch", `unsupported schemaVersion: ${String(m.schemaVersion)} (want ${MANIFEST_SCHEMA_VERSION})`, typeof m.id === "string" ? m.id : undefined);
  }
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) return bad("id must match /^[a-z][a-z0-9-]*$/");
  if (typeof m.label !== "string" || !m.label) return bad("label required");
  if (typeof m.transport !== "string" || !TRANSPORTS.includes(m.transport)) return bad("transport must be cli | sdk | native-sdk");
  if (!isObj(m.capabilities)) return bad("capabilities required");
  for (const k of CAP_KEYS) if (typeof m.capabilities[k] !== "boolean") return bad(`capabilities.${k} must be boolean`);
  if (m.catalog !== null) validateCatalog(m.catalog);
  return m as AgentManifest;
}
