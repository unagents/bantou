/** 認証切れの判定（対話・worker 共通の 1 か所）。利用の上限・model の拒否の文には当たらない。 */
export const AUTH_RE = /authentication_failed|not logged in|please run \/login|invalid api key/i;

/**
 * 利用者に見せる短い理由（提供元・子の process の文）。改行・制御文字を空白に、binary は捨て、秘密らしい物を伏せる:
 * `key=値`・`token: 値`・Bearer・`sk-…`・`eyJ…`・URL・長い英数字の列。`tail` なら末尾 max 字、既定は先頭 max 字。空になれば undefined。
 */
export function safeDetail(text: string | undefined, max = 200, tail = false): string | undefined {
  if (!text) return undefined;
  const sample = tail ? text.slice(-max * 4) : text.slice(0, max * 4);
  const ctl = (sample.match(/[\u0000-\u0008\u000e-\u001f\u007f�]/g) ?? []).length;
  if (ctl > sample.length / 10) return undefined; // binary
  const clean = sample
    .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 [redacted]")
    .replace(/\b([A-Za-z0-9_.-]*(?:key|token|secret|passw(?:or)?d|auth|credential|cookie)[A-Za-z0-9_.-]*)\s*[=:]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b[A-Za-z_][A-Za-z0-9_]*=\S+/g, (m) => `${m.slice(0, m.indexOf("="))}=[redacted]`)
    .replace(/\b(?:sk|pk|ghp|gho|xox[a-z]?|AKIA)[-_A-Za-z0-9]{8,}/g, "[redacted]")
    .replace(/eyJ[\w.-]+/g, "[redacted]")
    .replace(/[A-Za-z0-9+/_=#.-]{20,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (clean === "") return undefined;
  return tail ? clean.slice(-max) : clean.slice(0, max);
}
