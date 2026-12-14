/**
 * claude の認証 URL を画面の text から拾う（session の再 login と、名前つきの agent の login の runner で共有する）。
 * 拾う物: https で、host が claude.ai・claude.com・anthropic.com（sub domain を含む）、path に `oauth` を含む URL。
 * 長い形（claude.com/cai/oauth/authorize?…）も短い形（claude.ai/oauth/authorize?<値>）も当たる。
 * 当たらない時は `visit:` の次の行を採る（host は同じく検査する）。URL の中の値は log に出さない事。
 */

/** URL に使われる文字。 */
export const AUTH_URL_CHARS = "A-Za-z0-9%&=_.+~\\-?:/";
const HOST = "(?:[A-Za-z0-9-]+\\.)*(?:claude\\.ai|claude\\.com|anthropic\\.com)";
/** 広い形。末尾の切れ（直後に URL 以外の文字が要る）を保つ。 */
export const AUTH_URL_RE = new RegExp(`https://${HOST}/[${AUTH_URL_CHARS}]*oauth[${AUTH_URL_CHARS}]*(?=[^${AUTH_URL_CHARS}])`, "i");
const HOST_RE = new RegExp(`^${HOST}$`, "i");
const VISIT_RE = new RegExp(`visit:\\s*(https://[${AUTH_URL_CHARS}]+)(?=[^${AUTH_URL_CHARS}])`, "i");

/** URL の host が許す domain か。 */
export function isAuthHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

/** TUI の折返し（単独の改行）を除いて、認証 URL を拾う。拾えなければ undefined。 */
export function findAuthUrl(text: string): string | undefined {
  const joined = text.replace(/(?<!\n)\n(?!\n)/g, "");
  const m = AUTH_URL_RE.exec(joined)?.[0];
  if (m && isAuthHost(m)) return m;
  // visit: の次の行（折返しで行がつながった形も含む）
  const v = VISIT_RE.exec(joined)?.[1];
  if (v && isAuthHost(v)) return v;
  return undefined;
}
