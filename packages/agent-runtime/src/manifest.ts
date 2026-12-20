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

export type CatalogModel = { value: string; label: string };
/** 選べるモデルの一覧。defaultModel は models の value のどれか（必須の既定。自由入力は無い）。 */
export type AgentCatalog = { models: CatalogModel[]; defaultModel: string };

export type AgentManifest = {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  id: string;
  label: string;
  transport: AgentTransport;
  capabilities: AgentCapabilities;
  catalog: AgentCatalog;
};

const TRANSPORTS: readonly string[] = ["cli", "sdk", "native-sdk"];
const CAP_KEYS = ["interactive", "worker", "resume", "interrupt", "approval", "usage"] as const;
const ID_RE = /^[a-z][a-z0-9-]*$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (m: string): never => {
  throw new AgentRuntimeError("invalid_manifest", m);
};

export function validateCatalog(c: unknown): AgentCatalog {
  if (!isObj(c) || !Array.isArray(c.models)) return bad("catalog.models must be an array");
  const seen = new Set<string>();
  for (const m of c.models) {
    if (!isObj(m) || typeof m.value !== "string" || !m.value || typeof m.label !== "string") return bad("catalog model needs value and label");
    if (seen.has(m.value)) return bad(`catalog model duplicated: ${m.value}`);
    seen.add(m.value);
  }
  if (typeof c.defaultModel !== "string" || !seen.has(c.defaultModel)) return bad("catalog.defaultModel must be one of models");
  return c as AgentCatalog;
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
  validateCatalog(m.catalog);
  return m as AgentManifest;
}
