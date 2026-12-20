/** JAI の直近入力トークンの表示（Issue #23）。1K = 1,000。小数は最大 1 桁。末尾の .0 は省く。 */

/** 有限の非負整数だけを測れた値とする。不足・不正は null（0 で代用しない）。 */
export function jaiMeasuredTokens(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/** 500 -> "0.5K"、1,000 -> "1K"、12,440 -> "12.4K"、0 -> "0K"。不正は null。 */
export function formatJaiContextTokens(value: unknown): string | null {
  const n = jaiMeasuredTokens(value);
  if (n === null) return null;
  const rounded = Math.round((n / 1000) * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text}K`;
}

/** チャット上部のラベル。不正なら null（空表示）。 */
export function jaiContextLabel(value: unknown): string | null {
  const text = formatJaiContextTokens(value);
  return text === null ? null : `ctx ${text}`;
}

/** ツールチップ / 読み上げ名。実数と意味を伝える。 */
export function jaiContextAccessibleName(tokens: number): string {
  return `JAIの直近の入力: ${tokens.toLocaleString("en-US")}トークン`;
}

export type JaiContextUsage = { usedTokens: number; windowTokens: number | null; percent: number | null };

/** JAI のチャット上部だけ。上限や % が付いた値、不正値は出さない（Claude / Codex の書式へ落とさない）。 */
export function jaiContextView(usage: JaiContextUsage | null | undefined): { label: string; name: string } | null {
  if (!usage || usage.windowTokens !== null || usage.percent !== null) return null;
  const label = jaiContextLabel(usage.usedTokens);
  if (label === null) return null;
  return { label, name: jaiContextAccessibleName(usage.usedTokens) };
}
