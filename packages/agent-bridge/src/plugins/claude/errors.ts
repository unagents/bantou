/** 認証切れの判定（対話・worker 共通の 1 か所）。利用の上限・model の拒否の文には当たらない。 */
export const AUTH_RE = /authentication_failed|not logged in|please run \/login|invalid api key/i;

const REFUSAL_RE = /not exist|not found|not available|no access|invalid|unknown|issue with the selected model/i;
const KEY_PREFIX_RE = /^(?:sk-|pk-|ghp_|github_pat_|xox|AKIA|eyJ)/;
const SECRET_WORD_RE = /key|token|secret|passw|auth|credential|cookie|bearer|basic/i;
const LABEL_RE = /^(?:error|model|api|request|status|warning|claude|code|message|type)$/i;
const EDGE_RE = /^[()\[\]{}"'`.,;!?]+|[()\[\]{}"'`.,;!?]+$/g;

/**
 * 利用者に見せる「モデルの断り」の 1 行（決め D116: 出す物を絞る）。提供元・子の process の文のうち、
 * ・session が起動に使ったモデルの値をそのまま含む行、か ・英語の断りの文（model の語 + not exist / not found / invalid などを両方含む行）
 * だけを出す（最後の 1 行）。無ければ undefined。その行も、モデルの値と、断りの文の普通の語（英字だけ・20 字未満）だけを残し、
 * それ以外（= : @ :// を含む語・鍵の形・数字まじりの語・値の語）は [redacted] にする。制御文字・ANSI を除き、伏せてから max 字に切る。
 */
export function safeDetail(text: string | undefined, model?: string | null, max = 200): string | undefined {
  if (!text) return undefined;
  const sample = text.slice(-max * 40);
  const ctl = (sample.match(/[\u0000-\u0008\u000e-\u001a\u001c-\u001f\u007f�]/g) ?? []).length;
  if (ctl > sample.length / 10) return undefined; // binary
  const m = typeof model === "string" ? model.trim() : "";
  const lines = sample.replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "").split(/[\r\n\u2028\u2029\u0085]+/);
  let line: string | undefined;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if ((m !== "" && l.includes(m)) || (/model/i.test(l) && REFUSAL_RE.test(l))) { line = l; break; }
  }
  if (line === undefined) return undefined;
  const out: string[] = [];
  let hide = false;
  for (const w of line.replace(/[\u0000-\u001f\u007f]+/g, " ").split(/\s+/)) {
    if (w === "") continue;
    const core = w.replace(EDGE_RE, "");
    if (m !== "" && (core === m || w.replace(/^[("'`]+/, "").replace(/[)"'`.,;!?]+$/, "") === m)) { out.push(w); hide = false; continue; }
    const plain = /^[A-Za-z]{1,19}(?:'[a-z]{1,3})?$/.test(core) && !KEY_PREFIX_RE.test(core);
    const label = /^[A-Za-z]+:$/.test(w) && LABEL_RE.test(w.slice(0, -1)); // 「Error:」のような題の語は残し、次の語は伏せない
    const bad = hide || (!plain && !label) || w.includes("@") || w.includes("://") || w.includes("=") || (w.includes(":") && !label);
    out.push(bad ? "[redacted]" : w);
    hide = (/[=:]$/.test(w) && !label) || SECRET_WORD_RE.test(core) || (/^(?:is|are|was)$/i.test(core) && hide);
  }
  const clean = out.join(" ").replace(/(?:\[redacted\] ?)+/g, "[redacted] ").trim();
  return clean === "" ? undefined : clean.slice(0, max);
}
