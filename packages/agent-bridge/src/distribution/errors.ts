/** 取得・展開の失敗。message に資格を含めない（scrub 済み）。 */
export type DistributionErrorCode =
  | "source-invalid" | "disabled" | "no-artifact" | "version-mismatch" | "metadata-invalid" | "url-not-allowed"
  | "http-error" | "too-large" | "integrity-mismatch" | "sha256-mismatch" | "archive-invalid" | "manifest-invalid" | "credentials-invalid";

export class DistributionError extends Error {
  readonly code: DistributionErrorCode;
  constructor(code: DistributionErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "DistributionError";
    this.code = code;
  }
}

/** 資格の値（と Authorization 風の語）を文字列から消す。 */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join("[redacted]");
  return out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]");
}
