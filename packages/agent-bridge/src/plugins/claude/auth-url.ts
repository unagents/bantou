/**
 * claude の認証 URL を画面の text から拾う（session の再 login と、名前つきの agent の login の runner で共有する）。
 * 拾う物: https で、host が claude.ai・claude.com・anthropic.com（sub domain を含む）、path が認証の頁の形
 * （`/oauth/authorize` か `/cai/oauth/authorize`）の URL。userinfo・port 付きは拾わない。
 * 長い形（claude.com/cai/oauth/authorize?…）も短い形（claude.ai/oauth/authorize?<値>）も当たる。
 * 当たらない時は `visit:` の次の行を採る（host と path は同じく検査する）。URL の中の値は log に出さない事。
 */

/** URL に使われる文字。 */
export const AUTH_URL_CHARS = "A-Za-z0-9%&=_.+~\\-?:/";
const HOST = "(?:[A-Za-z0-9-]+\\.)*(?:claude\\.ai|claude\\.com|anthropic\\.com)";
/** 認証の頁の path。 */
const AUTH_PATHS = new Set(["/oauth/authorize", "/cai/oauth/authorize"]);
/** 狭い形。末尾の切れ（直後に URL 以外の文字が要る）を保つ。 */
export const AUTH_URL_RE = new RegExp(
  `https://${HOST}(?:/cai)?/oauth/authorize(?:\\?[${AUTH_URL_CHARS}]*)?(?=[^${AUTH_URL_CHARS}])`,
  "i",
);
const HOST_RE = new RegExp(`^${HOST}$`, "i");
const VISIT_RE = new RegExp(`visit:\\s*(https://[${AUTH_URL_CHARS}]+)(?=[^${AUTH_URL_CHARS}])`, "i");
/**
 * 端末の幅での折返し（単独の改行）。次の行が URL の文字だけで出来ている時だけ続きとみなす。
 * `Paste code here if prompted > ` のような別の文（空白を含む）は続きにしない。text の末尾の改行は、続きが次のチャンクで来るかもしれないので除く（途中の URL を採らない）。
 */
const WRAP_RE = new RegExp(`(?<!\\n)\\n(?!\\n)(?=[${AUTH_URL_CHARS}]+[ \\t]*(?:\\n|$)|$)`, "g");
/** URL の後に続く既知の文。この手前では必ず切る。 */
const FOLLOW_RE = /\n?([ \t]*Paste code here)/gi;

/** URL の host が許す domain か（https のみ）。 */
export function isAuthHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

/** URL が認証の頁か（https・許す host・port と userinfo 無し・path が認証の頁の形）。 */
export function isAuthUrl(url: string): boolean {
  if (!isAuthHost(url)) return false;
  try {
    const u = new URL(url);
    return u.port === "" && u.username === "" && u.password === "" && AUTH_PATHS.has(u.pathname);
  } catch {
    return false;
  }
}

/** TUI の折返しを戻して、認証 URL を拾う。拾えなければ undefined。 */
export function findAuthUrl(text: string): string | undefined {
  const joined = text.replace(FOLLOW_RE, "\n\n$1").replace(WRAP_RE, "");
  const m = AUTH_URL_RE.exec(joined)?.[0];
  if (m && isAuthUrl(m)) return m;
  // visit: の次の行（折返しで行がつながった形も含む）。同じ host と path の検査を通った物だけ
  const v = VISIT_RE.exec(joined)?.[1];
  if (v && isAuthUrl(v)) return v;
  return undefined;
}
