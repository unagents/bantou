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
}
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

/** A settings value typed by the plugin's current value (the manifest's schema is not in the catalog): a number stays a number, a boolean a boolean. */
export function parseSettingValue(prev: string | number | boolean, input: string | boolean): { value: string | number | boolean } | { error: string } {
  if (typeof prev === "boolean") return { value: input === true || input === "true" };
  if (typeof prev === "number") {
    const n = Number(String(input).trim());
    return String(input).trim() === "" || !Number.isFinite(n) ? { error: "数値を入れてください" } : { value: n };
  }
  return { value: String(input) };
}
