// claude の stream の形の引数（center の agents/claude/launch.ts から移した。出力は test/claude/golden/stream-args.json で固定）。

/**
 * claude の引数（stream の形。会話の表示 = conversation/claude-stream-driver.ts が使う）。
 * `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`
 * に、任意の `--resume <id>`・`--model`・`--append-system-prompt`・`--plugin-dir`・`--mcp-config`・`--settings` を足す。
 * TUI の形（buildClaudeArgs）は変えない。指示は引数でなく stdin の JSON 行で渡す。
 */
export function buildClaudeStreamArgs(opts: {
  /** 続きにする claude の session id。無ければ新しい会話。 */
  resume?: string;
  permissionMode?: string;
  model?: string;
  appendSystemPrompt?: string;
  pluginDirs?: string[];
  mcpConfig?: string | null;
  settings?: string | null;
}): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
    ...(opts.permissionMode ? ["--permission-mode", opts.permissionMode] : []),
    ...(opts.resume ? ["--resume", opts.resume] : []),
    ...(opts.model ? ["--model", opts.model] : []),
    ...(opts.appendSystemPrompt ? ["--append-system-prompt", opts.appendSystemPrompt] : []),
    ...(opts.pluginDirs ?? []).flatMap((d) => ["--plugin-dir", d]),
    ...(opts.mcpConfig ? ["--mcp-config", opts.mcpConfig] : []),
    ...(opts.settings ? ["--settings", opts.settings] : []),
  ];
}

/** stream の起動に渡す物（buildClaudeStreamArgs の引数のうち resume 以外）。 */
export type ClaudeStreamLaunchOpts = Omit<Parameters<typeof buildClaudeStreamArgs>[0], "resume">;

/**
 * 今の TUI の引数（buildClaudeArgs の形）から、stream の起動に同じ中身で渡す物を抜く（会話の表示 B11b）。
 * --permission-mode・--model・--append-system-prompt・--plugin-dir・--mcp-config・--settings を同じ値で渡す。
 * TUI だけに要る物（--remote-control・--continue・起動の指示 `-- <文>`・--settings の statusLine）は渡さない。
 */
export function claudeStreamOptsFromArgs(args: readonly string[]): ClaudeStreamLaunchOpts {
  const out: ClaudeStreamLaunchOpts = {};
  const pluginDirs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    const v = args[i + 1];
    if (v === undefined) break;
    if (a === "--permission-mode") out.permissionMode = v;
    else if (a === "--model") out.model = v;
    else if (a === "--append-system-prompt") out.appendSystemPrompt = v;
    else if (a === "--plugin-dir") pluginDirs.push(v);
    else if (a === "--mcp-config") out.mcpConfig = v;
    else if (a === "--settings") {
      const s = JSON.parse(v) as Record<string, unknown>;
      delete s.statusLine;
      if (Object.keys(s).length) out.settings = JSON.stringify(s);
    } else continue;
    i++;
  }
  if (pluginDirs.length) out.pluginDirs = pluginDirs;
  return out;
}
