/** 取得・展開の失敗。message に資格を含めない（scrub 済み）。 */
export type DistributionErrorCode =
  | "source-invalid" | "disabled" | "no-artifact" | "version-mismatch" | "metadata-invalid" | "url-not-allowed"
  | "not-implemented" | "http-error" | "too-large" | "integrity-mismatch" | "sha256-mismatch" | "archive-invalid" | "manifest-invalid" | "credentials-invalid" | "lock-timeout" | "lock-error";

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
  for (const s of secrets) {
    if (!s) continue;
    const b64 = Buffer.from(s).toString("base64");
    for (const f of new Set([s, b64, b64.replace(/=+$/, "")])) if (f) out = out.split(f).join("[redacted]");
  }
  return out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]");
}
