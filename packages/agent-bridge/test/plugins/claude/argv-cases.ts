// argv の golden の入力。期待は golden/argv.json（移す前の server/utils/bantou/claude.ts の出力を固定した物）。
export const BASE = {
  claude: "claude",
  sessionId: "11111111-2222-3333-4444-555555555555",
  mode: "new" as const,
  prompt: "hello",
  cwd: "/w",
  permissionMode: "acceptEdits",
  allowedTools: ["Read", "Bash(git *)"],
  disallowedTools: ["WebFetch"],
  extraArgs: [] as string[],
  timeoutMs: 1000,
};
export const CASES: Record<string, Record<string, unknown>> = {
  new_min: {},
  resume_min: { mode: "resume" },
  new_model: { model: "opus" },
  resume_model: { mode: "resume", model: "sonnet" },
  extra_args: { extraArgs: ["--settings", "{\"a\":1}", "--max-turns", "5"] },
  worker_args: { extraArgs: ["--model", "x"], workerArgs: ["--settings", "{\"b\":2}", "--model", "y"], model: "z" },
  mcp: { mcpConfig: "{\"mcpServers\":{\"a\":{\"command\":\"x\"}}}" },
  schema: { jsonSchema: "{\"type\":\"object\"}", appendSystemPrompt: "be brief" },
  dash_prompt: { prompt: "--help -p" },
  empty_tools: { allowedTools: [], disallowedTools: [] },
  extra_tools: { extraAllowedTools: ["Edit"], extraDisallowedTools: ["Write"] },
  sandbox_on: { capBashSandbox: true },
  sandbox_off: { capBashSandbox: false },
  all: {
    mode: "resume", model: "opus", extraArgs: ["--foo"], workerArgs: ["--bar", "1"],
    mcpConfig: "{}", appendSystemPrompt: "s", jsonSchema: "{}", extraAllowedTools: ["E"], extraDisallowedTools: ["W"],
    capBashSandbox: true, prompt: "-x",
  },
};
export const cases = () => Object.entries(CASES).map(([name, o]) => [name, { ...BASE, ...o }] as const);
