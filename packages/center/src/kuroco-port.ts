// Kuroco（独立フレームワーク）を受ける Center 側の口（external-plugin-catalog「Kurocoとの接続」・#82・#83）。
// 型は unagents/kuroco ce47465 の packages/contract/src/host.ts（暫定・独立 review 前）と同じ名前・形。
// 【Kuroco の確定版を受け入れたら、この file の型を @unagents/kuroco-contract 等の import に置き換える】（Bantou は型を複製して持たない前提）。
// Bantou は取得・展開・manifest の解析・import を持たない。manifest は読まず、preparePlugin が返す info だけを受ける。
import { ARCHS, PLATFORMS, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";

// ---- Kuroco 側の型（host.ts・manifest.ts・target.ts と同形）----
export interface KurocoPluginSource { versionListUrl: string }
export interface KurocoTarget { os: "linux" | "darwin" | "win32"; cpu: "x64" | "arm64"; libc?: "glibc" | "musl"; runtime?: "node" | "bun" }
export type SettingValue = string | number | boolean;
export interface SettingDef { type: "string" | "number" | "boolean"; default?: SettingValue; required?: boolean }
export interface ModeCapability { id: string; send: boolean }
export interface Capabilities { modes: ModeCapability[]; resume: boolean }
export interface ModelInfo { id: string; displayName: string; default?: boolean }
export interface AvailableVersion { version: string; target: KurocoTarget; sha256: string; pluginIds: string[] }
export interface PrepareRequest {
  source: KurocoPluginSource;
  /** 完全一致の版。 */
  version: string;
  target: KurocoTarget;
  /** 指定すれば必ず照合する。省略時は版一覧のダイジェストを照合する。 */
  expectedDigest?: string;
  signal?: AbortSignal;
}
export interface PluginInfo {
  pluginId: string;
  version: string;
  contractVersion: number;
  capabilities: Capabilities;
  targets: KurocoTarget[];
  models: ModelInfo[];
  settings: Record<string, SettingDef>;
}
export interface PreparedInfo { source: KurocoPluginSource; version: string; target: KurocoTarget; sha256: string; plugins: PluginInfo[] }
/** 不透明参照。この host・この runtime でだけ使える。保存しない・共有しない（Bantou は ref をカタログに保存しない）。 */
export type PreparedRef = object;
export interface PreparedPlugin { info: PreparedInfo; ref: PreparedRef }

/** createKuroco の戻り値のうち Center が使う分（Kuroco 型の Kuroco から createAgent を除いた物）。 */
export interface KurocoPort {
  inspectSource(source: KurocoPluginSource, signal?: AbortSignal): Promise<AvailableVersion[]>;
  preparePlugin(req: PrepareRequest): Promise<PreparedPlugin>;
  /** 同期。 */
  listModels(ref: PreparedRef, pluginId: string): ModelInfo[];
}

export class KurocoError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Kuroco の受入前の口。呼ぶと理由つきで失敗する（Bantou 側で取得を代行しない）。 */
export const kurocoNotAccepted: KurocoPort = {
  async inspectSource() { throw new KurocoError("unavailable", "Kuroco が未受入のため配布元を確認できない"); },
  async preparePlugin() { throw new KurocoError("unavailable", "Kuroco が未受入のため準備できない"); },
  listModels() { return []; },
};

// ---- Bantou の表現 ⇄ Kuroco の表現（口の所だけで変換する）----
/** Bantou の source（{ type: "https", url }）→ Kuroco の { versionListUrl }。 */
export const toKurocoSource = (s: PluginSource): KurocoPluginSource => ({ versionListUrl: s.url });

const LIBC_TO_KUROCO: Record<string, "glibc" | "musl"> = { gnu: "glibc", musl: "musl" };
const LIBC_FROM_KUROCO = { glibc: "gnu", musl: "musl" } as const;
/** Bantou の対象 ID（"<platform>-<arch>[-gnu|-musl]"）→ Kuroco の Target。Kuroco が扱えない platform・arch は throw。 */
export function toKurocoTarget(id: string): KurocoTarget {
  const [os, cpu, libc] = id.split("-");
  if (!(PLATFORMS as readonly string[]).includes(os ?? "") || !(ARCHS as readonly string[]).includes(cpu ?? "")) throw new Error(`不正な対象 ID: ${id}`);
  if (!["linux", "darwin", "win32"].includes(os!) || !["x64", "arm64"].includes(cpu!)) throw new Error(`Kuroco が扱えない対象: ${id}`);
  if (os === "linux" && libc === undefined) throw new Error(`不正な対象 ID: ${id}`);
  const t: KurocoTarget = { os: os as KurocoTarget["os"], cpu: cpu as KurocoTarget["cpu"] };
  if (libc !== undefined) { const l = LIBC_TO_KUROCO[libc]; if (!l) throw new Error(`不正な対象 ID: ${id}`); t.libc = l; }
  return t;
}

/** Kuroco の target が、host の Bantou 対象 ID の Target と同じか（runtime は見ない）。 */
export const sameTarget = (a: KurocoTarget, b: KurocoTarget): boolean => a.os === b.os && a.cpu === b.cpu && (a.libc ?? null) === (b.libc ?? null);

/** Kuroco の contractVersion（整数）→ Bantou のカタログの semver 文字列（"<n>.0.0"）。 */
export const contractVersionString = (n: number): string => `${n}.0.0`;

/** Kuroco の設定値の型検査（enum は Kuroco に無い）。 */
export function settingValueProblem(d: SettingDef, v: unknown): string | null {
  switch (d.type) {
    case "string": return typeof v === "string" && v.length <= 1000 ? null : "must be a string";
    case "number": return typeof v === "number" && Number.isFinite(v) ? null : "must be a finite number";
    case "boolean": return typeof v === "boolean" ? null : "must be a boolean";
  }
}

const BANTOU_MODES = ["interactive", "worker"] as const;
/** capabilities.modes[].id のうち Bantou の execution.modes に対応する物（interactive・worker 以外の id は無視）。 */
export const bantouModesOf = (c: Capabilities): ("interactive" | "worker")[] => BANTOU_MODES.filter((m) => c.modes.some((x) => x.id === m));

/** execution の確定値が info の設定・能力に従うか（未宣言のキー・型違い・required の欠け・modes が能力外は不可）。 */
export function executionProblems(exec: { modes: readonly string[]; settings: Record<string, SettingValue> }, info: Pick<PluginInfo, "settings" | "capabilities">): string[] {
  const p: string[] = [];
  for (const [k, v] of Object.entries(exec.settings)) {
    const d = Object.hasOwn(info.settings, k) ? info.settings[k] : undefined;
    if (!d) p.push(`settings.${k}: not declared in the plugin settings`);
    else { const pr = settingValueProblem(d, v); if (pr) p.push(`settings.${k}: ${pr}`); }
  }
  for (const [k, d] of Object.entries(info.settings)) if (d.required && !Object.hasOwn(exec.settings, k)) p.push(`settings.${k}: required`);
  const ok = bantouModesOf(info.capabilities);
  for (const m of exec.modes) if (!ok.includes(m as "interactive" | "worker")) p.push(`modes: ${m} is not a capability of the plugin`);
  return p;
}
