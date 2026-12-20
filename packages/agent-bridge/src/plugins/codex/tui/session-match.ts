// codex の端末の道の、起動中の process の照合と MCP の除外（center の agents/codex/adapter.ts から移した。動きは同じ）。

/** center の MCP 窓口のうち、codex に付けない物。bantou-messenger は center の身代わり（message_send・message_peers）と名前が重なる。 */
export const CODEX_EXCLUDED_MCP: readonly string[] = ["bantou-messenger"];

/**
 * 端末の codex の argv か（session の名前と完全一致）。起動の引数に center の MCP の header `X-Bantou-Session` の値として session 名が入る
 * （`http_headers={"X-Bantou-Session"="<名>"}`）。token 単位でなく header の対の完全一致で見る（foo と foobar を区別する）。`--no-daemon` を持つ codex だけ。
 */
export function matchesCodexSession(command: string, session: string): boolean {
  const tokens = command.split(/\s+/).filter((t) => t !== "");
  if (!tokens.includes("--no-daemon") || !tokens.some((t) => /(^|\/)codex(\.exe)?$/.test(t))) return false;
  return command.includes(`"X-Bantou-Session"="${session}"`);
}
