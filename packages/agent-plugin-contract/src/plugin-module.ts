/**
 * プラグインの module の export が実行の I/F に合うかの最小の検証（形だけ。中身の挙動は host の guard と契約 test が見る）。
 * node の module を import しない（browser でも読める）。
 */
import { isObj, type Problems, type Validated } from "./common.ts";
import { CATALOG_SCHEMA_VERSION, MANIFEST_SCHEMA_VERSION, type AgentCapabilities } from "./agent-manifest.ts";
import type { AgentPlugin } from "./run-contract.ts";

const TRANSPORTS: readonly string[] = ["cli", "sdk", "native-sdk"];
const CAP_KEYS: readonly (keyof AgentCapabilities)[] = ["interactive", "worker", "resume", "interrupt", "approval", "usage"];
const ID_RE = /^[a-z][a-z0-9-]*$/;

/** module の export（default か `plugin`）から AgentPlugin を取る。 */
export function pluginFromModule(mod: unknown): unknown {
  if (!isObj(mod)) return mod;
  return "plugin" in mod ? mod.plugin : "default" in mod ? mod.default : mod;
}

/** AgentPlugin の形の検証: manifest（schemaVersion・id・label・transport・capabilities・catalog）と create が関数である事。 */
export function validateAgentPlugin(input: unknown): Validated<AgentPlugin> {
  const p: Problems = [];
  if (!isObj(input)) return { ok: false, problems: ["plugin: must be an object"] };
  const m = input.manifest;
  if (!isObj(m)) p.push("manifest: must be an object");
  else {
    if (m.schemaVersion !== MANIFEST_SCHEMA_VERSION) p.push(`manifest.schemaVersion: must be ${MANIFEST_SCHEMA_VERSION}`);
    if (typeof m.id !== "string" || !ID_RE.test(m.id)) p.push("manifest.id: invalid");
    if (typeof m.label !== "string" || m.label === "") p.push("manifest.label: must be a non-empty string");
    if (typeof m.transport !== "string" || !TRANSPORTS.includes(m.transport)) p.push("manifest.transport: invalid");
    if (!isObj(m.capabilities)) p.push("manifest.capabilities: must be an object");
    else for (const k of CAP_KEYS) if (typeof m.capabilities[k] !== "boolean") p.push(`manifest.capabilities.${k}: must be boolean`);
    if (m.catalog !== null) {
      const c = m.catalog;
      if (!isObj(c) || c.schemaVersion !== CATALOG_SCHEMA_VERSION || !Array.isArray(c.models) || typeof c.recommendedModelId !== "string") p.push("manifest.catalog: must be null or a model catalog");
    }
  }
  if (typeof input.create !== "function") p.push("create: must be a function");
  return p.length ? { ok: false, problems: p } : { ok: true, value: input as unknown as AgentPlugin };
}

/** create の結果（AgentInstance）の形の検証: probe・start が関数である事。 */
export function validateAgentInstance(input: unknown): Validated<unknown> {
  const p: Problems = [];
  if (!isObj(input)) return { ok: false, problems: ["instance: must be an object"] };
  for (const k of ["probe", "start"]) if (typeof input[k] !== "function") p.push(`${k}: must be a function`);
  return p.length ? { ok: false, problems: p } : { ok: true, value: input };
}

/** start の結果（AgentHandle）の形の検証。 */
export function validateAgentHandle(input: unknown): Validated<unknown> {
  const p: Problems = [];
  if (!isObj(input)) return { ok: false, problems: ["handle: must be an object"] };
  if (!isObj(input.capabilities)) p.push("capabilities: must be an object");
  if (!input.events || typeof (input.events as Record<symbol, unknown>)[Symbol.asyncIterator] !== "function") p.push("events: must be async iterable");
  for (const k of ["send", "interrupt", "setModel", "setPermissionMode", "close"]) if (typeof input[k] !== "function") p.push(`${k}: must be a function`);
  return p.length ? { ok: false, problems: p } : { ok: true, value: input };
}
