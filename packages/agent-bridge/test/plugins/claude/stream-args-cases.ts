// stream の引数の golden の入力。期待は golden/stream-args.json（移す前の center/src/agents/claude/launch.ts の出力を固定した物）。
export const STREAM_CASES: Record<string, Record<string, unknown>> = {
  empty: {},
  resume: { resume: "sess-1" },
  mode: { permissionMode: "acceptEdits" },
  model: { model: "opus" },
  append: { appendSystemPrompt: "be brief -- ok" },
  plugins: { pluginDirs: ["/p/a", "/p/b"] },
  mcp: { mcpConfig: "{\"mcpServers\":{}}" },
  mcp_null: { mcpConfig: null, settings: null },
  settings: { settings: "{\"permissions\":{\"allow\":[\"x\"]}}" },
  all: {
    resume: "sess-2", permissionMode: "plan", model: "sonnet", appendSystemPrompt: "s",
    pluginDirs: ["/p/a"], mcpConfig: "{}", settings: "{\"a\":1}",
  },
};
export const FROM_ARGS_CASES: Record<string, string[]> = {
  none: [],
  tui: ["--remote-control", "x-cap", "--permission-mode", "default", "--model", "opus", "--append-system-prompt", "S", "--plugin-dir", "/a", "--plugin-dir", "/b", "--mcp-config", "{}", "--settings", "{\"statusLine\":{\"type\":\"command\"},\"permissions\":{\"allow\":[\"a\"]}}", "--continue", "--", "start now"],
  only_status: ["--settings", "{\"statusLine\":{}}"],
  dash_first: ["--", "--model", "x"],
  dangling: ["--model"],
};
