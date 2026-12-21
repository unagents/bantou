/** 配布物 manifest V1（`manifestVersion: 1`）。browser でも読める。runtime/manifest.ts とは独立。 */
import { type Problems, type Validated, bool, canonicalJson, done, isObj, obj, pluginId, rejectUnknown, semver, isSecretKey, str, targetIdField } from "./common.ts";

export const PLUGIN_MANIFEST_VERSION = 1 as const;
export const ENTRYPOINT_KINDS = ["node-module", "native-addon", "cli-adapter"] as const;
export type EntrypointKind = (typeof ENTRYPOINT_KINDS)[number];
export const RUNTIME_NAMES = ["node", "bun"] as const;
export type RuntimeName = (typeof RUNTIME_NAMES)[number];
export const SETTINGS_SCHEMA_VERSION = 1 as const;
export const SETTING_TYPES = ["string", "number", "boolean", "enum"] as const;
export type SettingType = (typeof SETTING_TYPES)[number];
export type SettingValue = string | number | boolean;

export type PluginCapabilities = { interactive: boolean; worker: boolean; resume: boolean; interrupt: boolean; approval: boolean; usage: boolean };
export type PluginModel = { id: string; label: string };
export type SettingField = { key: string; type: SettingType; default: SettingValue; values?: string[] };
export type PluginManifestV1 = {
  manifestVersion: typeof PLUGIN_MANIFEST_VERSION;
  pluginId: string;
  version: string;
  contractVersion: string;
  /** 対応する対象 ID（OS／CPU／libc を含む）。 */
  targets: string[];
  runtimes: { name: RuntimeName; range: string }[];
  /** cliName: kind が cli-adapter の時だけ必須。host が解決する既存 CLI の名前（path を含まない）。 */
  entrypoint: { path: string; kind: EntrypointKind; cliName?: string };
  capabilities: PluginCapabilities;
  models: { models: PluginModel[]; defaultModelId: string };
  settings: { schemaVersion: typeof SETTINGS_SCHEMA_VERSION; fields: SettingField[] };
};

const CAP_KEYS = ["interactive", "worker", "resume", "interrupt", "approval", "usage"] as const;
const MODEL_ID_RE = /^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]{0,199}$/;
const CLI_NAME_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/;
const SETTING_KEY_RE = /^[a-z][A-Za-z0-9]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

/** パック内の相対パスか。絶対・`..`・空 segment・`\`・NUL・drive・URL 風は不可。 */
export function relativePathProblem(v: unknown): string | null {
  if (typeof v !== "string" || !v) return "must be a non-empty string";
  if (v.length > 300 || CONTROL_RE.test(v)) return "too long or has control characters";
  if (v.startsWith("/") || v.includes("\\") || /^[A-Za-z]:/.test(v) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(v) || v.startsWith("~")) return "must be a relative path inside the pack";
  const segs = v.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return "must not contain empty, '.' or '..' segments (path escape)";
  return null;
}

export function settingValueProblem(f: Pick<SettingField, "type" | "values">, v: unknown): string | null {
  switch (f.type) {
    case "string": return typeof v === "string" && v.length <= 1000 ? null : "must be a string";
    case "number": return typeof v === "number" && Number.isFinite(v) ? null : "must be a finite number";
    case "boolean": return typeof v === "boolean" ? null : "must be a boolean";
    case "enum": return typeof v === "string" && (f.values ?? []).includes(v) ? null : "must be one of the declared values";
  }
}

export function validateSettingsSchema(v: unknown, path: string, p: Problems): PluginManifestV1["settings"] {
  const out: PluginManifestV1["settings"] = { schemaVersion: SETTINGS_SCHEMA_VERSION, fields: [] };
  const o = obj(v, path, p);
  if (!o) return out;
  rejectUnknown(o, ["schemaVersion", "fields"], path, p);
  if (o.schemaVersion !== SETTINGS_SCHEMA_VERSION) p.push(`${path}.schemaVersion: unsupported settings schema version (supported: ${SETTINGS_SCHEMA_VERSION})`);
  if (!Array.isArray(o.fields)) {
    p.push(`${path}.fields: must be an array`);
    return out;
  }
  const seen = new Set<string>();
  o.fields.forEach((raw, i) => {
    const fp = `${path}.fields[${i}]`;
    const f = obj(raw, fp, p);
    if (!f) return;
    rejectUnknown(f, ["key", "type", "default", "values"], fp, p);
    const key = typeof f.key === "string" && SETTING_KEY_RE.test(f.key) ? f.key : (p.push(`${fp}.key: invalid key`), "");
    if (key && isSecretKey(key)) p.push(`${fp}.key: secret-like setting names are not allowed`);
    if (key && seen.has(key)) p.push(`${fp}.key: duplicate key ${key}`);
    seen.add(key);
    const type = (SETTING_TYPES as readonly string[]).includes(f.type as string) ? (f.type as SettingType) : (p.push(`${fp}.type: unknown setting type`), null);
    if (!type) return;
    let values: string[] | undefined;
    if (type === "enum") {
      if (Array.isArray(f.values) && f.values.length > 0 && f.values.every((x) => typeof x === "string" && x) && new Set(f.values).size === f.values.length) values = f.values as string[];
      else p.push(`${fp}.values: enum needs unique non-empty strings`);
    } else if (f.values !== undefined) p.push(`${fp}.values: only allowed for enum`);
    const dp = settingValueProblem({ type, values }, f.default);
    if (dp) p.push(`${fp}.default: ${dp}`);
    out.fields.push({ key, type, default: f.default as SettingValue, ...(values ? { values } : {}) });
  });
  return out;
}

export function validateManifestV1(input: unknown): Validated<PluginManifestV1> {
  const p: Problems = [];
  const o = obj(input, "", p);
  if (!o) return done(null as never, p);
  rejectUnknown(o, ["manifestVersion", "pluginId", "version", "contractVersion", "targets", "runtimes", "entrypoint", "capabilities", "models", "settings"], "", p);
  if (o.manifestVersion !== PLUGIN_MANIFEST_VERSION) p.push(`manifestVersion: unsupported (supported: ${PLUGIN_MANIFEST_VERSION})`);
  const id = pluginId(o.pluginId, "pluginId", p) ?? "";
  const version = semver(o.version, "version", p) ?? "";
  const contractVersion = semver(o.contractVersion, "contractVersion", p) ?? "";

  const targets: string[] = [];
  if (!Array.isArray(o.targets) || o.targets.length === 0) p.push("targets: must be a non-empty array");
  else o.targets.forEach((t, i) => {
    const s = targetIdField(t, `targets[${i}]`, p);
    if (s) targets.push(s);
  });
  if (new Set(targets).size !== targets.length) p.push("targets: duplicate target");

  const runtimes: PluginManifestV1["runtimes"] = [];
  if (!Array.isArray(o.runtimes) || o.runtimes.length === 0) p.push("runtimes: must be a non-empty array");
  else o.runtimes.forEach((r, i) => {
    const rp = `runtimes[${i}]`;
    const ro = obj(r, rp, p);
    if (!ro) return;
    rejectUnknown(ro, ["name", "range"], rp, p);
    if (!(RUNTIME_NAMES as readonly string[]).includes(ro.name as string)) p.push(`${rp}.name: unknown runtime`);
    runtimes.push({ name: ro.name as RuntimeName, range: str(ro.range, `${rp}.range`, p, 100) });
  });

  let entrypoint = { path: "", kind: "node-module" as EntrypointKind };
  const eo = obj(o.entrypoint, "entrypoint", p);
  if (eo) {
    rejectUnknown(eo, ["path", "kind", "cliName"], "entrypoint", p);
    const pp = relativePathProblem(eo.path);
    if (pp) p.push(`entrypoint.path: ${pp}`);
    if (!(ENTRYPOINT_KINDS as readonly string[]).includes(eo.kind as string)) p.push(`entrypoint.kind: unknown execution kind (${String(eo.kind)})`);
    const cli = eo.cliName;
    if (eo.kind === "cli-adapter") {
      if (cli === undefined) p.push("entrypoint.cliName is required for cli-adapter");
      else if (typeof cli !== "string" || !CLI_NAME_RE.test(cli) || cli === "." || cli === "..") p.push("entrypoint.cliName: invalid CLI name (only [A-Za-z0-9._-], no path)");
    } else if (cli !== undefined) p.push("entrypoint.cliName is only allowed for cli-adapter");
    entrypoint = { path: eo.path as string, kind: eo.kind as EntrypointKind, ...(typeof cli === "string" && eo.kind === "cli-adapter" ? { cliName: cli } : {}) };
  }

  const capabilities = {} as PluginCapabilities;
  const co = obj(o.capabilities, "capabilities", p);
  if (co) {
    rejectUnknown(co, CAP_KEYS, "capabilities", p);
    for (const k of CAP_KEYS) capabilities[k] = bool(co[k], `capabilities.${k}`, p);
  }

  const models: PluginManifestV1["models"] = { models: [], defaultModelId: "" };
  const mo = obj(o.models, "models", p);
  if (mo) {
    rejectUnknown(mo, ["models", "defaultModelId"], "models", p);
    if (!Array.isArray(mo.models) || mo.models.length === 0) p.push("models.models: must be a non-empty array");
    else mo.models.forEach((m, i) => {
      const mp = `models.models[${i}]`;
      const x = obj(m, mp, p);
      if (!x) return;
      rejectUnknown(x, ["id", "label"], mp, p);
      if (typeof x.id !== "string" || !MODEL_ID_RE.test(x.id)) p.push(`${mp}.id: invalid model id`);
      const label = str(x.label, `${mp}.label`, p, 100);
      if (CONTROL_RE.test(label)) p.push(`${mp}.label: control characters`);
      models.models.push({ id: x.id as string, label });
    });
    const ids = models.models.map((m) => m.id);
    if (new Set(ids).size !== ids.length) p.push("models.models: duplicate model id");
    if (typeof mo.defaultModelId !== "string" || !ids.includes(mo.defaultModelId)) p.push("models.defaultModelId: must be one of models");
    models.defaultModelId = mo.defaultModelId as string;
  }

  const settings = validateSettingsSchema(o.settings, "settings", p);
  return done({ manifestVersion: PLUGIN_MANIFEST_VERSION, pluginId: id, version, contractVersion, targets, runtimes, entrypoint, capabilities, models, settings }, p);
}

/** 正規化: 順序のある集合を整列。冪等。入力は検証済みであること。 */
export function normalizeManifestV1(m: PluginManifestV1): PluginManifestV1 {
  return {
    ...m,
    targets: [...m.targets].sort(),
    runtimes: [...m.runtimes].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export const manifestsEqual = (a: PluginManifestV1, b: PluginManifestV1): boolean => canonicalJson(normalizeManifestV1(a)) === canonicalJson(normalizeManifestV1(b));
export const isManifestLike = isObj;
