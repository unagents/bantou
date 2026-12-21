// Pure parts of the agent plugin management screen (no import of the app, so a test can load it).
export type AgentPluginState = "ready" | "preparing" | "not-installed" | "failed";
export type AgentPluginSource =
  | { type: "npm"; registry: "npmjs" | "github-packages" | "gitea-packages"; host?: string; package: string }
  | { type: "release"; provider: "github" | "gitea"; host?: string; repo: string; tagPrefix?: "v" | "" };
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
  /** The adopted version's manifest settings schema. null while the manifest cannot be read. */
  settingsSchema: AgentPluginSettingsSchema | null;
  /** Last time a newer version was looked for (epoch ms). */
  lastCheckAt: number | null;
  /** Why a newer version was not adopted (the current one is kept). */
  updateError: string | null;
}
export interface AgentPluginModels { models: { id: string; label: string }[]; defaultModelId: string }
export interface AgentPluginSettingField { key: string; type: "string" | "number" | "boolean" | "enum"; default: string | number | boolean; values?: string[] }
export interface AgentPluginSettingsSchema { schemaVersion: number; fields: AgentPluginSettingField[] }
export interface AgentPluginCatalog { catalogId: string; revision: number; plugins: AgentPluginEntry[] }

/** The five kinds of source the screen offers (nothing else: no URL, no branch). */
export const SOURCE_KINDS = [
  { value: "npmjs", label: "npmjs" },
  { value: "github-packages", label: "GitHub Packages" },
  { value: "gitea-packages", label: "Gitea Packages" },
  { value: "github-release", label: "GitHub Release" },
  { value: "gitea-release", label: "Gitea Release" },
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number]["value"];

export interface SourceForm { kind: SourceKind; host: string; package: string; repo: string; tagPrefix: "v" | "" }
export const emptySourceForm = (): SourceForm => ({ kind: "npmjs", host: "", package: "", repo: "", tagPrefix: "v" });

const isNpm = (k: SourceKind) => k === "npmjs" || k === "github-packages" || k === "gitea-packages";
/** Which fields the form shows for a kind. */
export const sourceFields = (k: SourceKind) => ({ host: k === "gitea-packages" || k === "gitea-release", package: isNpm(k), repo: !isNpm(k), tagPrefix: !isNpm(k) });

/** The form → the source the contract takes, or the reason it cannot be sent (the center's own refusal is shown as it comes). */
export function buildSource(f: SourceForm): { source: AgentPluginSource } | { error: string } {
  const shown = sourceFields(f.kind);
  const host = f.host.trim();
  if (shown.host && !host) return { error: "host を入れてください（Gitea の host 名）" };
  if (shown.package) {
    const pkg = f.package.trim();
    if (!/^@[^/\s]+\/[^/\s]+$/.test(pkg)) return { error: "package は @scope/name の形で入れてください" };
    const registry = f.kind as "npmjs" | "github-packages" | "gitea-packages";
    return { source: { type: "npm", registry, ...(shown.host ? { host } : {}), package: pkg } };
  }
  const repo = f.repo.trim();
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) return { error: "repo は owner/name の形で入れてください" };
  return { source: { type: "release", provider: f.kind === "github-release" ? "github" : "gitea", ...(shown.host ? { host } : {}), repo, tagPrefix: f.tagPrefix } };
}

export function sourceLabel(s: AgentPluginSource): string {
  if (s.type === "npm") {
    const reg = s.registry === "npmjs" ? "npmjs" : s.registry === "github-packages" ? "GitHub Packages" : `Gitea Packages${s.host ? ` ${s.host}` : ""}`;
    return `${reg}: ${s.package}`;
  }
  return `${s.provider === "github" ? "GitHub Release" : `Gitea Release${s.host ? ` ${s.host}` : ""}`}: ${s.repo}`;
}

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
  return { fields: e.settingsSchema.fields };
}

/** The starting draft of a field: the current value, else the schema default (numbers as text for the input). */
export function settingDraft(f: AgentPluginSettingField, current: Record<string, string | number | boolean> | undefined): string | boolean {
  const v = current && Object.hasOwn(current, f.key) ? current[f.key]! : f.default;
  return typeof v === "number" ? String(v) : typeof v === "boolean" ? v : String(v);
}

/** A settings value typed by the manifest's field (not by the current value). */
export function parseSettingField(f: AgentPluginSettingField, input: string | boolean): { value: string | number | boolean } | { error: string } {
  if (f.type === "boolean") return { value: input === true || input === "true" };
  if (f.type === "number") {
    const n = Number(String(input).trim());
    return String(input).trim() === "" || !Number.isFinite(n) ? { error: "数値を入れてください" } : { value: n };
  }
  if (f.type === "enum") return f.values?.includes(String(input)) ? { value: String(input) } : { error: `次のどれかを選んでください: ${(f.values ?? []).join(", ")}` };
  return { value: String(input) };
}

/** The models line of a row: the manifest's models with the default marked; null before adoption. */
export function modelsLabel(m: AgentPluginModels | null): string | null {
  if (!m) return null;
  return m.models.map((x) => (x.id === m.defaultModelId ? `${x.label}（既定）` : x.label)).join(", ");
}

/** When a newer version was last looked for (local time, minute precision); null: never. */
export function lastCheckLabel(at: number | null): string | null {
  if (at == null) return null;
  const d = new Date(at);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}
