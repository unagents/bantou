/**
 * The input of a max parallel: empty = the default (null); otherwise an integer 1–32. Returns the reason when it cannot be sent.
 * NFKC first, so full-width digits (「１０」) count as digits.
 */
export function parseMaxParallel(raw: string): { value: number | null } | { error: string } {
  const s = raw.normalize("NFKC").trim();
  if (s === "") return { value: null };
  if (!/^\d+$/.test(s)) return { error: "1〜32 の整数を入れてください（空にすると既定に戻ります）" };
  const n = Number(s);
  if (n < 1 || n > 32) return { error: "1〜32 の整数を入れてください（空にすると既定に戻ります）" };
  return { value: n };
}
