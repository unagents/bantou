/** 認証切れの判定（対話・worker 共通の 1 か所）。利用の上限・model の拒否の文には当たらない。 */
export const AUTH_RE = /authentication_failed|not logged in|please run \/login|invalid api key/i;

/** 理由の種類と、stderr・reason の文から種類を決める目印（英語の語だけ。提供元の文は出さず、ここの目印の有無だけを見る）。上から順に当てる。 */
export const MODEL_REFUSAL_KINDS: readonly { kind: string; markers: readonly RegExp[] }[] = [
  { kind: "見つからない", markers: [/not_found_error/i, /not exist/i, /not found/i, /\b404\b/] },
  { kind: "権限が無い", markers: [/permission/i, /does not have access/i, /no access/i, /not have access/i, /forbidden/i, /\b403\b/] },
  { kind: "この地域では使えない", markers: [/region/i, /country/i] },
  { kind: "この使い方では使えない", markers: [/not supported/i] },
];
/** 種類の目印が無くても、モデルの断りの文と分かる目印（種類は「分からない」） */
export const MODEL_REFUSAL_CONTEXT: readonly RegExp[] = [/issue with the selected model/i, /(?:invalid|unknown|unavailable|not available) model/i, /model[^\n]{0,80}(?:invalid|unknown|unavailable|not available)/i];
export const MODEL_REFUSAL_UNKNOWN = "分からない";

/**
 * 利用者に見せる「モデルの断り」の 1 文（決め D118）。提供元の文は 1 文字も出さない。出すのは決まった日本語の文と、
 * 理由の種類（目印で決める）と、こちらの記録のモデルの値（制御文字を除いて 60 字まで）だけ。
 * モデルの文脈（D119）が無い・目印が 1 つも無い（断りと分からない）・モデルの値が無い時は undefined（呼ぶ側は今までの文のまま、何も足さない）。
 */
export function modelRefusalText(text: string | undefined, model?: string | null): string | undefined {
  if (!text || typeof model !== "string") return undefined;
  const m = model.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "").trim().slice(0, 60);
  if (m === "") return undefined;
  const sample = text.slice(-8000);
  // D119: モデルの文脈（model の語・起動の値・提供元の断りの形）が無ければ、種類の目印があっても決まった文を出さない
  const hasContext = /model/i.test(sample) || sample.includes(m) || MODEL_REFUSAL_CONTEXT.some((re) => re.test(sample));
  if (!hasContext) return undefined;
  let kind = MODEL_REFUSAL_KINDS.find((k) => k.markers.some((re) => re.test(sample)))?.kind;
  if (kind === undefined && (MODEL_REFUSAL_CONTEXT.some((re) => re.test(sample)) || (/[^\u0000-\u007f]/.test(sample) && sample.includes(m)))) kind = MODEL_REFUSAL_UNKNOWN;
  if (kind === undefined) return undefined;
  return `claude がモデル「${m}」を使えないと答えた（${kind}）。session の設定でモデルを選び直す`;
}
