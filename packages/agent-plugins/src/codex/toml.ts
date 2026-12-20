/** codex の `-c key=value` の value は TOML として読まれる。値を TOML の文字列・配列・inline table にする。 */

/** TOML の basic string。JSON の escape に、TOML が生で許さない DEL と、対の無い surrogate の扱いを足す。 */
export function tomlString(s: string): string {
  return JSON.stringify(s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd")).replace(/\u007f/g, "\\u007f");
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
export const tomlKey = (k: string): string => (BARE_KEY.test(k) ? k : tomlString(k));

export const tomlArray = (items: string[]): string => `[${items.join(",")}]`;

/** value は、すでに TOML の形にした文字列。 */
/** quoteKeys = key を必ず引用符で囲む（header の名前や glob など、利用者の文字が入る table 用）。 */
export const tomlTable = (entries: [string, string][], quoteKeys = false): string => `{${entries.map(([k, v]) => `${quoteKeys ? tomlString(k) : tomlKey(k)}=${v}`).join(",")}}`;
