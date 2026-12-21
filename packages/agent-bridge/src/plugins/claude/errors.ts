/** 認証切れの判定（対話・worker 共通の 1 か所）。利用の上限・model の拒否の文には当たらない。 */
export const AUTH_RE = /authentication_failed|not logged in|please run \/login|invalid api key/i;

/** 語の境目で合わせる（前後が英数字でない。`_` は境目として扱う: permission_error） */
const word = (src: string): RegExp => new RegExp(`(?<![A-Za-z0-9])(?:${src})(?![A-Za-z0-9])`, "i");

/** 理由の種類（token と、利用者に見せる語）。種類は下の「提供元の既知の断りの形」が決める（語の目印だけでは決めない: 決め D125） */
export const MODEL_REFUSAL_KINDS: readonly { kind: string; token: string }[] = [
  { kind: "見つからない", token: "model_refused:not_found" },
  { kind: "権限が無い", token: "model_refused:permission" },
  { kind: "この地域では使えない", token: "model_refused:region" },
  { kind: "この使い方では使えない", token: "model_refused:usage" },
];
const KIND_NOT_FOUND = MODEL_REFUSAL_KINDS[0]!;
const KIND_PERMISSION = MODEL_REFUSAL_KINDS[1]!;
const KIND_REGION = MODEL_REFUSAL_KINDS[2]!;
const KIND_USAGE = MODEL_REFUSAL_KINDS[3]!;
const JSON_ERROR_TYPE_RE = /"type"\s*:\s*"(not_found_error|permission_error|invalid_request_error)"/;
const JSON_MESSAGE_RE = /"message"\s*:\s*"((?:[^"\\]|\\.){0,500})"/;
/** message 全体が `model: <空白を含まない 1 語>`（前後の空白は許す。決め D128） */
const MESSAGE_IS_MODEL_RE = /^\s*model:\s*[^\s]+\s*$/i;
const SELECTED_MODEL_RE = /issue with the selected model/i;
const CODEX_RE = /not supported when using Codex with a ChatGPT account/i;
/** `model <X> does not exist` / `model <X> is not available in your region|country`（X は引用符つきでもよい。起動の値と完全一致の時だけ使う） */
const SUBJECT_MODEL_RE = /(?<![A-Za-z0-9])model\s+(?:'([^'\s]+)'|"([^"\s]+)"|`([^`\s]+)`|([^\s'"`]+))\s+(?:(does not exist)|is not available in your (?:region|country))/gi;

/** 1 行が提供元の既知のモデルの断りの形なら、その種類（決め D125）。 */
function knownRefusalKind(line: string, model?: string | null): { kind: string; token: string } | undefined {
  if (SELECTED_MODEL_RE.test(line)) {
    const exist = /may not exist/i.test(line);
    const access = /may not have access/i.test(line);
    return exist ? KIND_NOT_FOUND : access ? KIND_PERMISSION : { kind: MODEL_REFUSAL_UNKNOWN, token: MODEL_REFUSAL_UNKNOWN_TOKEN };
  }
  const t = JSON_ERROR_TYPE_RE.exec(line);
  if (t) {
    const msg = JSON_MESSAGE_RE.exec(line);
    if (msg && MESSAGE_IS_MODEL_RE.test(msg[1]!)) {
      return t[1] === "not_found_error" ? KIND_NOT_FOUND : t[1] === "permission_error" ? KIND_PERMISSION : { kind: MODEL_REFUSAL_UNKNOWN, token: MODEL_REFUSAL_UNKNOWN_TOKEN };
    }
  }
  if (CODEX_RE.test(line)) return KIND_USAGE;
  if (typeof model === "string" && model.trim() !== "") {
    for (const m of line.matchAll(SUBJECT_MODEL_RE)) {
      if ((m[1] ?? m[2] ?? m[3] ?? m[4]) === model.trim()) return m[5] ? KIND_NOT_FOUND : KIND_REGION;
    }
  }
  return undefined;
}
/** 一時的な障害（モデルの断りにしない） */
const TRANSIENT_RE = word("503|529|overloaded(?:_error)?|temporarily unavailable|rate[ _-]?limit(?:ed)?");
export const MODEL_REFUSAL_UNKNOWN = "分からない";
export const MODEL_REFUSAL_UNKNOWN_TOKEN = "model_refused:unknown";
/** result 行の is_error で、種類が決まらない時の token */
export const RESULT_ERROR_TOKEN = "is_error";

/** 起動の値の整形: ANSI の escape 列・Unicode の書式の文字（Cf）・制御文字・「」を除き、code point で 60 字に切り、trim */
export function sanitizeModelValue(model: string): string {
  const noAnsi = model
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-Z\\-_]/g, "");
  const clean = noAnsi.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "").replace(/\p{Cf}/gu, "").replace(/[「」]/g, "");
  return Array.from(clean).slice(0, 60).join("").trim();
}

/**
 * 利用者に見せる「モデルの断り」の 1 文（決め D118・D120）。提供元の文は 1 文字も出さない。出すのは決まった日本語の文と、
 * 理由の種類（目印で決める）と、こちらの記録のモデルの値（整形済み）だけ。
 * 提供元の既知のモデルの断りの形（決め D125）の行だけ出す。語の近さ・起動の値が在るだけでは出さない。
 * 一時的な障害の行・既知の形が無い・モデルの値が無い時は undefined（呼ぶ側は今までの文のまま、何も足さない）。
 */
export function modelRefusalText(text: string | undefined, model?: string | null): string | undefined {
  if (!text || typeof model !== "string") return undefined;
  const m = sanitizeModelValue(model);
  if (m === "") return undefined;
  const kind = refusalKindOf(text, model);
  if (kind === undefined) return undefined;
  return `claude がモデル「${m}」を使えないと答えた（${kind.kind}）。session の設定でモデルを選び直す`;
}

/** 文から断りの種類を決める（1 行ごと。提供元の既知の断りの形だけ。新しい行から見る）。 */
function refusalKindOf(text: string, model?: string | null): { kind: string; token: string } | undefined {
  const lines = text.slice(-8000).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (TRANSIENT_RE.test(line)) continue;
    const k = knownRefusalKind(line, model);
    if (k) return k;
  }
  return undefined;
}

/**
 * result 行の文を「種類の token」にする（決め D122）。提供元の文は reason にも event にも載せない。
 * auth（ログインの切れ）/ model_refused:<種類> / is_error（それ以外・一時的な障害）。
 */
export function resultReasonToken(text: string | undefined, model?: string | null): string {
  if (!text) return RESULT_ERROR_TOKEN;
  if (AUTH_RE.test(text)) return "auth";
  return refusalKindOf(text, model)?.token ?? RESULT_ERROR_TOKEN;
}

/** error の result の判定に使う元の文（決め D132）。result が空なら errors を "; " で結んだ文。interactive と normalize で同じにする。 */
export function resultSourceText(line: { result?: unknown; errors?: unknown }): string {
  if (typeof line.result === "string" && line.result.trim() !== "") return line.result.trim();
  return Array.isArray(line.errors) ? line.errors.filter((x): x is string => typeof x === "string").join("; ") : "";
}

/** token から決まった文（モデルの断り）。token が断りでない・モデルの値が無い時は undefined。 */
export function modelRefusalTextFromToken(token: string | undefined, model?: string | null): string | undefined {
  if (typeof model !== "string" || !token) return undefined;
  const k = token === MODEL_REFUSAL_UNKNOWN_TOKEN ? MODEL_REFUSAL_UNKNOWN : MODEL_REFUSAL_KINDS.find((x) => x.token === token)?.kind;
  if (k === undefined) return undefined;
  const m = sanitizeModelValue(model);
  if (m === "") return undefined;
  return `claude がモデル「${m}」を使えないと答えた（${k}）。session の設定でモデルを選び直す`;
}
