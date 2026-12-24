// Kuroco（独立フレームワーク）を受ける Center 側の口（external-plugin-catalog「Kurocoとの接続」・#82・#83）。
// 型は @kuroco/contract のものをそのまま使う（Bantou は型を複製して持たない）。
// Bantou は取得・展開・manifest の解析・import を持たない。manifest は読まず、preparePlugin が返す info だけを受ける。
import { isAbsolute } from "node:path";
import { hostTarget, isForbiddenEntryKey, type PluginSource } from "@agent-hand/bantou-agent-bridge/contract";
import { buildKurocoOptions, createKurocoPrepareHost, isAllowedSourceUrl, type KurocoPrepareHost } from "@agent-hand/bantou-agent-bridge/kuroco";
import { KurocoError, type AvailableVersion, type Capabilities, type ModelInfo, type PluginInfo, type PluginSource as KurocoPluginSource, type PreparedInfo, type PreparedRef, type PrepareRequest, type SettingDef, type Target as KurocoTarget } from "@kuroco/contract";
import { createKuroco, type AgentInfo, type KurocoSDK } from "@kuroco/runtime";
export { KurocoError };
export type { AgentInfo };
export type { AvailableVersion, Capabilities, ModelInfo, PluginInfo, KurocoPluginSource, PreparedInfo, PreparedRef, PrepareRequest, SettingDef, KurocoTarget };
export type SettingValue = string | number | boolean;

/** Center が使う準備側の口（agent-bridge の createKurocoPrepareHost と同形。createAgent・start は含めない）。 */
export type KurocoPort = KurocoPrepareHost & {
  /** 管理者の追加の処理の間だけ、その source の origin を許す（終わったら成功でも失敗でも外す）。登録に成功した source はカタログの許可に入る。 */
  withSourceAllowed?<T>(source: KurocoPluginSource, fn: () => Promise<T>): Promise<T>;
};

/** 本物の口。store は Center のデータの置き場の下。許す配布元はカタログに登録された物（＋管理者が追加で確かめる source の origin）。資格は渡さない。 */
export function createCenterKurocoPort(o: { storeDir: string; catalogSources: () => readonly PluginSource[]; log?: (m: string) => void; /** test 用（隔離 HTTPS の CA）。本番は渡さない。 */ credentials?: Parameters<typeof buildKurocoOptions>[0]["credentials"] }): KurocoPort {
  if (!isAbsolute(o.storeDir)) throw new Error("kuroco port: storeDir は絶対パス");
  const extra = new Map<string, number>(); // origin → 処理中の数
  const originOf = (url: string): string | null => { try { const u = new URL(url); return u.protocol === "https:" && !u.username && !u.password ? u.origin : null; } catch { return null; } };
  const origins = (): string[] => [...new Set([...o.catalogSources().map((s) => originOf(s.url)), ...extra.keys()].filter((x): x is string => !!x))];
  const options = buildKurocoOptions({ storeDir: o.storeDir, allowedOrigins: [], logger: { warn: o.log, error: o.log } });
  // 許す一覧は呼び出しごとに引く（登録・削除に追従する）。リダイレクトの各段でも同じ判定。
  options.resolveSourceAccess = async (url: string) => {
    if (!isAllowedSourceUrl(url, origins())) return { allowed: false };
    const cred = await o.credentials?.(url);
    return { allowed: true, ...(cred ?? {}) };
  };
  const host = createKurocoPrepareHost({ storeDir: o.storeDir, allowedOrigins: [] }, createKuroco(options));
  const withSourceAllowed = async <T>(source: KurocoPluginSource, fn: () => Promise<T>): Promise<T> => {
    const og = originOf(source.versionListUrl);
    if (og) extra.set(og, (extra.get(og) ?? 0) + 1);
    try { return await fn(); } finally {
      if (og) { const n = (extra.get(og) ?? 1) - 1; if (n <= 0) extra.delete(og); else extra.set(og, n); }
    }
  };
  return {
    withSourceAllowed,
    // 追加の確認（登録前）は管理者の操作。その call の間だけ、その source の origin を許す。
    inspectSource(source, signal) { return withSourceAllowed(source, () => host.inspectSource(source, signal)); },
    preparePlugin: (req) => host.preparePlugin(req),
    listModels: (ref, id) => host.listModels(ref, id),
  };
}

/** Kuroco の受入前の口（test 用の既定）。 */
export const kurocoNotAccepted: KurocoPort = {
  async inspectSource() { throw new Error("Kuroco の口が無い"); },
  async preparePlugin() { throw new Error("Kuroco の口が無い"); },
  listModels() { return []; },
};

// ---- 利用側（SDK）の台帳照会（#83）----
/**
 * 配置済みのエージェントの台帳照会。返すのは SDK の AgentInfo（models: { key, value }[]・defaultModel）そのままで、Bantou は形を作り替えない。
 * 無い名前は null。読むだけで、loadAgent（登録）・createAgent（起動）は呼ばない。
 */
export type KurocoAgentLedger = (name: string) => AgentInfo | null;

/**
 * SDK の agents（管理用 manifest を毎回読む照会。import はしない）から台帳照会を作る。
 * sdk は configure 済みの物を呼ぶ側が渡す（既定は置かない。未設定の SDK で Kuroco の既定の置き場を黙って読まないため）。
 */
export function createKurocoAgentLedger(sdk: Pick<KurocoSDK, "agents">): KurocoAgentLedger {
  return (name) => {
    const agents = sdk.agents;
    return Object.hasOwn(agents, name) ? agents[name]! : null;
  };
}

// ---- Bantou の表現 ⇄ Kuroco の表現（口の所だけで変換する）----
/** Bantou の source（{ type: "https", url }）→ Kuroco の { versionListUrl }。 */
export const toKurocoSource = (s: PluginSource): KurocoPluginSource => ({ versionListUrl: s.url });

/** この host の Kuroco Target（os = process.platform、cpu = process.arch、libc = glibc | musl、runtime = 'bun'）。linux の libc は hostTarget の判定に従う。 */
export function kurocoHostTarget(): KurocoTarget {
  const [, , libc] = hostTarget().split("-");
  const t: KurocoTarget = { os: process.platform as KurocoTarget["os"], cpu: process.arch as KurocoTarget["cpu"], runtime: "bun" };
  if (libc === "gnu") t.libc = "glibc"; else if (libc === "musl") t.libc = "musl";
  return t;
}

/** カタログ・版一覧の行の対象 row が、host の対象に合うか（row の libc・runtime の省略は不問）。 */
export const targetMatches = (host: KurocoTarget, row: KurocoTarget): boolean =>
  host.os === row.os && host.cpu === row.cpu && (row.libc === undefined || host.libc === undefined || row.libc === host.libc) && (row.runtime === undefined || host.runtime === undefined || row.runtime === host.runtime);

/** 対象の完全一致（省略も含めて）。 */
export const sameTarget = (a: KurocoTarget, b: KurocoTarget): boolean => a.os === b.os && a.cpu === b.cpu && (a.libc ?? null) === (b.libc ?? null) && (a.runtime ?? null) === (b.runtime ?? null);

/** Kuroco の contractVersion（整数）→ Bantou のカタログの semver 文字列（"<n>.0.0"）。 */
export const contractVersionString = (n: number): string => `${n}.0.0`;

/** Kuroco の設定値の型検査（values があれば、その中の値だけ）。 */
export function settingValueProblem(d: SettingDef, v: unknown): string | null {
  const t = typeOfValue(d, v);
  if (t) return t;
  if (d.values && !d.values.includes(v as SettingValue)) return `must be one of ${d.values.map((x) => JSON.stringify(x)).join(", ")}`;
  return null;
}
function typeOfValue(d: SettingDef, v: unknown): string | null {
  switch (d.type) {
    case "string": return typeof v === "string" && v.length <= 1000 ? null : "must be a string";
    case "number": return typeof v === "number" && Number.isFinite(v) ? null : "must be a finite number";
    case "boolean": return typeof v === "boolean" ? null : "must be a boolean";
  }
}

/** info の SettingDef の自己整合（values は type の型・default は values 内）。通れば null。 */
export function settingDefProblem(k: string, d: SettingDef): string | null {
  if (isForbiddenEntryKey(k)) return `settings.${k}: この名前の設定は使えない（env・shell・path・auth などの任意の実行）`;
  if (d.values !== undefined) {
    if (!Array.isArray(d.values) || d.values.length === 0) return `settings.${k}: values は 1 件以上の配列`;
    for (const [i, v] of d.values.entries()) {
      if (typeOfValue(d, v)) return `settings.${k}: values に型違いの値`;
      if (d.values.indexOf(v) !== i) return `settings.${k}: values に重複`;
    }
  }
  if (d.default !== undefined) { const pr = settingValueProblem(d, d.default); if (pr) return `settings.${k}: default ${pr}`; }
  return null;
}

/** required で default が無く、まだ値が入っていないキー（起動の可否は別。状態に「設定が要る」を出すだけ）。 */
export const missingRequired = (schema: PluginInfo["settings"], settings: Record<string, SettingValue>): string[] =>
  Object.entries(schema).filter(([k, d]) => d.required && d.default === undefined && !Object.hasOwn(settings, k)).map(([k]) => k);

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
