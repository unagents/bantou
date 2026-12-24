// Pure parts of the agent plugin management screen (no import of the app, so a test can load it).
export type AgentPluginState = "ready" | "preparing" | "not-installed" | "failed";
export type AgentPluginSource = { type: "https"; url: string };
export interface AgentPluginExecution {
  modes: ("interactive" | "worker")[];
  startupTimeoutMs: number;
  settingsSchemaVersion: number;
  settings: Record<string, string | number | boolean>;
}
export interface AgentPluginEntry {
  pluginId: string;
  enabled: boolean;
  source: AgentPluginSource;
  pluginVersion: string | null;
  contractVersion: string | null;
  execution: AgentPluginExecution | null;
  state: AgentPluginState;
  lastError: string | null;
  /** The adopted version's manifest models. null before adoption. */
  models: AgentPluginModels | null;
  /** The Kuroco SDK ledger's answer for this agent (key / value / defaultModel), as the SDK returns it. null if not in the ledger. */
  agentModels: AgentPluginAgentModels | null;
  /** The adopted version's manifest settings schema. null while the manifest cannot be read. */
  settingsSchema: AgentPluginSettingsSchema | null;
  /** Last time a newer version was looked for (epoch ms). */
  lastCheckAt: number | null;
  /** Why a newer version was not adopted (the current one is kept). */
  updateError: string | null;
}
/** Kuroco's ModelInfo (provisional contract): `default` may be absent on every model, and the list may be empty. */
export type AgentPluginModels = { id: string; displayName: string; default?: boolean }[];
/** Kuroco SDK's AgentInfo (rc.2): `key` is the unique reference key that doubles as the display name, `value` is the real model name (may repeat), `defaultModel` is a key. */
export type AgentPluginAgentModels = { models: { key: string; value: string }[]; defaultModel: string };
/** Kuroco's settings: key -> definition (no enum, `default` optional, `required` optional). */
export type AgentPluginSettingsSchema = Record<string, { type: "string" | "number" | "boolean"; default?: string | number | boolean; required?: boolean; values?: (string | number | boolean)[] }>;
export type AgentPluginSettingField = { key: string } & AgentPluginSettingsSchema[string];
export interface AgentPluginCatalog { catalogId: string; revision: number; plugins: AgentPluginEntry[] }

export interface SourceForm { url: string }
export const emptySourceForm = (): SourceForm => ({ url: "" });

/** The form → the source the contract takes: one HTTPS version-list URL (public and private alike; no secrets in the URL). */
export function buildSource(f: SourceForm): { source: AgentPluginSource } | { error: string } {
  const raw = f.url.trim();
  let u: URL;
  try { u = new URL(raw); } catch { return { error: "版一覧の URL（https://…）を入れてください" }; }
  if (u.protocol !== "https:") return { error: "URL は https である必要があります" };
  if (u.username || u.password || u.search || u.hash || raw.includes("?") || raw.includes("#")) return { error: "URL に認証情報・query・fragment を含めないでください（秘密値は入れません）" };
  return { source: { type: "https", url: u.toString() } };
}

export const sourceLabel = (s: AgentPluginSource): string => s.url;

export const stateLabel = (s: AgentPluginState): string => ({ ready: "利用可", preparing: "準備中", "not-installed": "未導入", failed: "失敗" })[s];

/** The row's version / state text: the adopted version, or why there is none. */
export const versionLabel = (e: Pick<AgentPluginEntry, "pluginVersion" | "state">): string => e.pluginVersion ?? (e.state === "preparing" ? "準備中" : "未採用");

export function isForbidden(e: unknown): boolean {
  const x = e as { code?: string; status?: number } | null;
  return x?.code === "FORBIDDEN" || x?.status === 403;
}
export const FORBIDDEN_TEXT = "この接続には書き込みの権限がありません（管理者の接続だけが追加・変更できます）";
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");

/** The fields the settings editor shows: the manifest's schema (no secret fields in it), or why it cannot be edited. */
export function settingFields(e: Pick<AgentPluginEntry, "settingsSchema" | "execution">): { fields: AgentPluginSettingField[] } | { reason: string } {
  if (!e.settingsSchema) return { reason: "manifest を読めないため、実行設定は編集できません" };
  if (!e.execution) return { reason: "実行設定が未採用のため編集できません" };
  return { fields: Object.entries(e.settingsSchema).map(([key, d]) => ({ key, ...d })) };
}

/** The starting draft of a field: the current value, else the schema default (numbers as text for the input). */
export function settingDraft(f: AgentPluginSettingField, current: Record<string, string | number | boolean> | undefined): string | boolean {
  const v = current && Object.hasOwn(current, f.key) ? current[f.key] : f.default;
  if (v === undefined) return f.type === "boolean" ? false : "";
  return typeof v === "number" ? String(v) : typeof v === "boolean" ? v : String(v);
}

/** A settings value typed by the manifest's field (not by the current value). */
export function parseSettingField(f: AgentPluginSettingField, input: string | boolean): { value: string | number | boolean } | { skip: true } | { error: string } {
  if (f.type === "boolean") return { value: input === true || input === "true" };
  if (f.values) { // values があれば、その中の値だけ（select の値は文字列で来る）
    const hit = f.values.find((v) => String(v) === String(input));
    return hit === undefined ? { error: "選べる値の中から選んでください" } : { value: hit };
  }
  const blank = String(input).trim() === "";
  if (f.type === "number") {
    if (blank) return f.required ? { error: "数値を入れてください" } : { skip: true };
    const n = Number(String(input).trim());
    return !Number.isFinite(n) ? { error: "数値を入れてください" } : { value: n };
  }
  if (blank && f.default === undefined && !f.required) return { skip: true };
  return { value: String(input) };
}

/** The models line of a row: the manifest's models with the default marked; null before adoption. */
export function modelsLabel(m: AgentPluginModels | null, agent: AgentPluginAgentModels | null = null): string | null {
  // The SDK ledger wins when it has this agent: show the key (the display name), the real name when it differs, and mark the default key.
  if (agent && agent.models.length) {
    return agent.models.map((x) => `${x.key === x.value ? x.key : `${x.key} [${x.value}]`}${x.key === agent.defaultModel ? "（既定）" : ""}`).join(", ");
  }
  if (!m || !m.length) return null;
  return m.map((x) => (x.default ? `${x.displayName}（既定）` : x.displayName)).join(", ");
}

/** When a newer version was last looked for (local time, minute precision); null: never. */
export function lastCheckLabel(at: number | null): string | null {
  if (at == null) return null;
  const d = new Date(at);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

/** Per-server sync status (#84): the applied master revision and the per-plugin preparation are separate; a notice sent (notified) is not applied. */
export interface CatalogRef { catalogId: string; revision: number }
export interface PluginPrepareStatus { pluginId: string; pluginVersion: string | null; state: "ready" | "preparing" | "failed"; reason: string | null }
export interface AgentPluginCatalogSync { server: string; applied: CatalogRef | null; matchesMaster: boolean; notified: CatalogRef | null; plugins: PluginPrepareStatus[] }

export const appliedLabel = (s: Pick<AgentPluginCatalogSync, "applied">): string => (s.applied ? `適用 rev ${s.applied.revision}` : "未適用");
export const matchLabel = (s: Pick<AgentPluginCatalogSync, "applied" | "matchesMaster">): string => (!s.applied ? "マスタ未適用" : s.matchesMaster ? "マスタと一致" : "マスタと不一致");
export const notifiedLabel = (s: Pick<AgentPluginCatalogSync, "notified">): string | null => (s.notified ? `通知済み rev ${s.notified.revision}（未適用）` : null);
export const prepareLabel = (s: PluginPrepareStatus["state"]): string => ({ ready: "準備済み", preparing: "準備中", failed: "準備失敗" })[s];
