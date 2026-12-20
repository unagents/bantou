import { withoutClaudeParentMarkers } from "@agent-hand/bantou-agent-bridge/runtime/process";

// 親の claude の印の一覧と外す関数の本体は agent-bridge の `./runtime/process`。
export { CLAUDE_PARENT_SESSION_ENV, CLAUDE_PARENT_SESSION_ENV_NAMES, withoutClaudeParentMarkers } from "@agent-hand/bantou-agent-bridge/runtime/process";

/**
 * 子プロセスの環境変数を合成する。優先順は base < 設定 file の env。
 * base（center の env）からは、center の外の Claude Code の session から引き継いだ親の session の印を外す
 * （session の claude が自分を別の session の子と見なし、transcript を保存しなくなるため）。設定で書いた env の値は外さない。
 * 合成後に ANTHROPIC_API_KEY（remote-control が失敗する）と TMUX を除く（config からは注入できない）。
 */
export function mergeChildEnv(base: NodeJS.ProcessEnv, remoteControlEnv?: Record<string, string>, projectEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...withoutClaudeParentMarkers(base), ...remoteControlEnv, ...projectEnv };
  delete env.ANTHROPIC_API_KEY;
  delete env.TMUX;
  return env;
}
