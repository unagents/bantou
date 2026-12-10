/**
 * The input of a max parallel: empty = the default (null); otherwise an integer 1–32. Returns the reason when it cannot be sent.
 * Only the full-width digits ０-９ (U+FF10–FF19) are read as the ASCII digits (「１０」 = 10). Other look-alikes
 * (「①」「²」「𝟏」「Ⅸ」) and full-width signs (「－」「＋」「．」) are refused, not normalized.
 */
export function parseMaxParallel(raw: string): { value: number | null } | { error: string } {
  const s = raw.replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xff10 + 0x30)).trim();
  if (s === "") return { value: null };
  if (!/^\d+$/.test(s)) return { error: "1〜32 の整数を入れてください（空にすると既定に戻ります）" };
  const n = Number(s);
  if (n < 1 || n > 32) return { error: "1〜32 の整数を入れてください（空にすると既定に戻ります）" };
  return { value: n };
}
