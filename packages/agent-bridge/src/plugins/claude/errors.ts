/** 認証切れの判定（対話・worker 共通の 1 か所）。利用の上限・model の拒否の文には当たらない。 */
export const AUTH_RE = /authentication_failed|not logged in|please run \/login|invalid api key/i;

/** 語の境目で合わせる（前後が英数字でない。`_` は境目として扱う: permission_error） */
const word = (src: string): RegExp => new RegExp(`(?<![A-Za-z0-9])(?:${src})(?![A-Za-z0-9])`, "i");

/** 理由の種類と、stderr・reason の文から種類を決める目印（英語の語だけ。提供元の文は出さず、ここの目印の有無だけを見る）。上から順に当てる。同じ 1 行の中で見る。 */
export const MODEL_REFUSAL_KINDS: readonly { kind: string; token: string; markers: readonly RegExp[] }[] = [
  { kind: "見つからない", token: "model_refused:not_found", markers: [word("not_found_error"), word("not exist"), word("not found"), word("404")] },
  { kind: "権限が無い", token: "model_refused:permission", markers: [word("permission"), word("does not have access"), word("no access"), word("not have access"), word("forbidden"), word("403")] },
  { kind: "この地域では使えない", token: "model_refused:region", markers: [word("region"), word("country")] },
  { kind: "この使い方では使えない", token: "model_refused:usage", markers: [word("not supported")] },
];
/** 提供元のモデルの断りの形（種類の目印が無くても断りと分かる。model の語が在るだけでは文脈にしない） */
export const MODEL_REFUSAL_CONTEXT: readonly RegExp[] = [
  /issue with the selected model/i,
  /(?:invalid|unknown|unavailable|not available) model/i,
  /(?<![A-Za-z0-9])model(?![A-Za-z0-9])[^\n]{0,80}(?:invalid|unknown|unavailable|not available)/i,
  /not_found_error[^\n]*(?<![A-Za-z0-9])model(?![A-Za-z0-9])/i,
  /(?<![A-Za-z0-9])model(?![A-Za-z0-9])[^\n]*not_found_error/i,
  /permission_error[^\n]*(?<![A-Za-z0-9])model(?![A-Za-z0-9])/i,
  /(?<![A-Za-z0-9])model(?![A-Za-z0-9])[^\n]*permission_error/i,
];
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

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 利用者に見せる「モデルの断り」の 1 文（決め D118・D120）。提供元の文は 1 文字も出さない。出すのは決まった日本語の文と、
 * 理由の種類（目印で決める）と、こちらの記録のモデルの値（整形済み）だけ。
 * 文脈（起動の値が語として同じ行に在る / 提供元の断りの形）と種類の目印が同じ 1 行の中で合う時だけ出す。
 * 一時的な障害の行・文脈が無い・目印が無い・モデルの値が無い時は undefined（呼ぶ側は今までの文のまま、何も足さない）。
 */
export function modelRefusalText(text: string | undefined, model?: string | null): string | undefined {
  if (!text || typeof model !== "string") return undefined;
  const m = sanitizeModelValue(model);
  if (m === "") return undefined;
  const valueRe = new RegExp(`(?<![A-Za-z0-9])${escapeRe(m)}(?![A-Za-z0-9])`);
  const kind = refusalKindOf(text, valueRe);
  if (kind === undefined) return undefined;
  return `claude がモデル「${m}」を使えないと答えた（${kind.kind}）。session の設定でモデルを選び直す`;
}

/** 文から断りの種類を決める（同じ 1 行の中。valueRe = 起動の値。無ければ提供元の断りの形だけを文脈にする）。 */
function refusalKindOf(text: string, valueRe?: RegExp): { kind: string; token: string } | undefined {
  const lines = text.slice(-8000).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (TRANSIENT_RE.test(line)) continue;
    const shape = MODEL_REFUSAL_CONTEXT.some((re) => re.test(line));
    if (!shape && !(valueRe && valueRe.test(line))) continue;
    const k = MODEL_REFUSAL_KINDS.find((k) => k.markers.some((re) => re.test(line)));
    if (k) return { kind: k.kind, token: k.token };
    if (shape) return { kind: MODEL_REFUSAL_UNKNOWN, token: MODEL_REFUSAL_UNKNOWN_TOKEN };
  }
  return undefined;
}

/**
 * result 行の文を「種類の token」にする（決め D122）。提供元の文は reason にも event にも載せない。
 * auth（ログインの切れ）/ model_refused:<種類> / is_error（それ以外・一時的な障害）。
 */
export function resultReasonToken(text: string | undefined): string {
  if (!text) return RESULT_ERROR_TOKEN;
  if (AUTH_RE.test(text)) return "auth";
  return refusalKindOf(text)?.token ?? RESULT_ERROR_TOKEN;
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
