/**
 * Claude Code が自分の子 process（Bash の tool・hook・MCP の server・その中で起こした物）に付ける「親の session の印」。
 * center がそれらの子として起動される（Claude Code の session の中から app・center を開いた、その env を引き継いだ）と、
 * 印が center の env に入り、center が起こす session の claude にそのまま渡る。すると claude は自分を「別の session の子」と見なし、
 * 例えば対話の session の transcript を保存しなくなる（「Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker」）。
 * center が起こす claude は独立した session なので、外から引き継いだ印はどれも渡さない。
 *
 * 一覧は claude 2.1.333 が子へ付ける変数（子の env を作る所で付ける物と、再起動の時に消す物）から取った。
 * center 自身が意図して渡す変数（BANTOU_SESSION_TOKEN・AGENT_MESSENGER_*・BANTOU_MEMORY_SECRET_n 等）と、
 * 利用者の設定である CLAUDE_CONFIG_DIR・CLAUDE_CODE_USE_* 等は含めない（前方一致で消さず、名前で列挙する）。
 */
export const CLAUDE_PARENT_SESSION_ENV: readonly { name: string; why: string }[] = [
  // transcript が保存されない不具合の直接の原因。対話の session でこれが在ると、claude は transcript と入力の履歴を書かない
  { name: "CLAUDE_CODE_CHILD_SESSION", why: "親の session の子である印。在ると対話の session が transcript を保存しない" },
  { name: "CLAUDECODE", why: "Claude Code の中で動いている印。在ると claude が自分を入れ子の起動と見なす（人が直接起こした session として扱わない）" },
  { name: "CLAUDE_CODE_SESSION_ID", why: "親の session の id。在ると親の session から派生した session として記録される" },
  { name: "CLAUDE_CODE_SESSION_ATTENDED", why: "親の session に人が付いているかの印。親の状態で、center の session の物ではない" },
  { name: "CLAUDE_PID", why: "親の claude の pid" },
  { name: "CLAUDE_CODE_CHILD_NOTES_DIR", why: "親の session 用の子の記録の dir。別の session の dir に書かせない" },
  { name: "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS", why: "起こした親の session の id の列。在ると親の session から派生した session として記録される" },
  { name: "CLAUDE_CODE_STARTER_MAY_HOLD_CONNECTOR_FILE", why: "親の session が connector の file を持っている事の印。親の状態" },
  { name: "CLAUDE_CODE_MESSAGING_SOCKET", why: "親の session の messaging の socket。別の session の口に繋がせない" },
  { name: "CLAUDE_CODE_MESSAGING_TOKEN", why: "親の session の messaging の鍵。別の session の鍵を渡さない" },
  { name: "CLAUDE_CODE_ENTRYPOINT", why: "親の起動の種類（sdk-cli 等）。在ると claude が自分の起動の種類を親の物と取り違える" },
  { name: "CLAUDE_CODE_EXECPATH", why: "親の claude の実行ファイルの場所。center が起こす claude は自分で決める" },
  { name: "CLAUDE_EFFORT", why: "親の session の effort。center の session は自分の設定で決める" },
  { name: "AI_AGENT", why: "親の Claude Code が agent の子に付ける印" },
];

/** CLAUDE_PARENT_SESSION_ENV の名前だけ。 */
export const CLAUDE_PARENT_SESSION_ENV_NAMES: readonly string[] = CLAUDE_PARENT_SESSION_ENV.map((e) => e.name);

/** env から親の session の印を外した複製を返す（元の env は変えない）。 */
export function withoutClaudeParentMarkers(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const name of CLAUDE_PARENT_SESSION_ENV_NAMES) delete out[name];
  return out;
}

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
