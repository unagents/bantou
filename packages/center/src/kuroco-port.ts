// Kuroco（独立フレームワーク）を受ける Center 側の口（external-plugin-catalog「Kurocoとの接続」・#83）。
// 公式 SDK（@kuroco/runtime の kuroco）をそのまま使う。Bantou は取得・展開・manifest の解析・import を持たない。
// 公式 SDK に対応が無い物（版の一覧・版指定の準備・設定の schema・capabilities.modes・contractVersion）はここに作らない（#91）。
import { isAbsolute } from "node:path";
import { hostTarget, isForbiddenEntryKey, type CatalogArtifact } from "@agent-hand/bantou-agent-bridge/contract";
import { KurocoError } from "@kuroco/contract";
import { kuroco } from "@kuroco/runtime";
export { KurocoError };

/** 公式 SDK の agent の情報（models: key・value・contextWindow?、defaultModel）。型は SDK から引く（複製しない）。 */
export type AgentInfo = (typeof kuroco)["agents"][string];
export type ModelInfo = AgentInfo["models"][number];
export type SettingValue = string | number | boolean;

/** Center が使う公式 SDK の操作（配置と照会だけ。createAgent は含めない）。本物は kuroco そのもの。 */
export type KurocoPort = Pick<typeof kuroco, "loadAgent" | "agents">;

/** 本物の口。配置の基点を起動時に 1 回だけ決める（配置先は <baseDir>/.kuroco）。同じ process の createAgent も同じ基点を見る。 */
export function createCenterKurocoPort(o: { baseDir: string }): KurocoPort {
  if (!isAbsolute(o.baseDir)) throw new Error("kuroco port: baseDir は絶対パス");
  kuroco.configure(o.baseDir);
  return kuroco;
}

/** Kuroco の受入前の口（test 用の既定）。 */
export const kurocoNotAccepted: KurocoPort = {
  async loadAgent() { throw new Error("Kuroco の口が無い"); },
  agents: {},
};

// ---- カタログの対象（Bantou のカタログ項目の artifacts[].target）----
export type KurocoTarget = CatalogArtifact["target"];

/** この host の対象（os = process.platform、cpu = process.arch、libc = glibc | musl、runtime = 'bun'）。linux の libc は hostTarget の判定に従う。 */
export function kurocoHostTarget(): KurocoTarget {
  const [, , libc] = hostTarget().split("-");
  const t: KurocoTarget = { os: process.platform as KurocoTarget["os"], cpu: process.arch as KurocoTarget["cpu"], runtime: "bun" };
  if (libc === "gnu") t.libc = "glibc"; else if (libc === "musl") t.libc = "musl";
  return t;
}

/** カタログの行の対象 row が、host の対象に合うか（row の libc・runtime の省略は不問）。 */
export const targetMatches = (host: KurocoTarget, row: KurocoTarget): boolean =>
  host.os === row.os && host.cpu === row.cpu && (row.libc === undefined || host.libc === undefined || row.libc === host.libc) && (row.runtime === undefined || host.runtime === undefined || row.runtime === host.runtime);

/** 対象の完全一致（省略も含めて）。 */
export const sameTarget = (a: KurocoTarget, b: KurocoTarget): boolean => a.os === b.os && a.cpu === b.cpu && (a.libc ?? null) === (b.libc ?? null) && (a.runtime ?? null) === (b.runtime ?? null);

// ---- 設定・modes の検証（公式 SDK に元データが無い。型は Center が持ち、値の出所は #91 の判断待ち。仮の値は作らない）----
export type SettingDef = { type: "string" | "number" | "boolean"; default?: SettingValue; required?: boolean; values?: readonly SettingValue[] };
export type SettingsSchema = Record<string, SettingDef>;
export type Capabilities = { modes: readonly { id: string }[] };

/** 設定値の型検査（values があれば、その中の値だけ）。 */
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

/** SettingDef の自己整合（values は type の型・default は values 内）。通れば null。 */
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
export const missingRequired = (schema: SettingsSchema, settings: Record<string, SettingValue>): string[] =>
  Object.entries(schema).filter(([k, d]) => d.required && d.default === undefined && !Object.hasOwn(settings, k)).map(([k]) => k);

const BANTOU_MODES = ["interactive", "worker"] as const;
/** capabilities.modes[].id のうち Bantou の execution.modes に対応する物（interactive・worker 以外の id は無視）。 */
export const bantouModesOf = (c: Capabilities): ("interactive" | "worker")[] => BANTOU_MODES.filter((m) => c.modes.some((x) => x.id === m));

/** execution の確定値が設定・能力に従うか（未宣言のキー・型違い・required の欠け・modes が能力外は不可）。 */
export function executionProblems(exec: { modes: readonly string[]; settings: Record<string, SettingValue> }, info: { settings: SettingsSchema; capabilities: Capabilities }): string[] {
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
