// 合成の型（公開の検証だけで使う）。非公開の @jai-tools/agent-sdk の代わりに、center の typecheck の境界を埋める。
// 本物の SDK の型は見ずに、center の src が読む項目だけから書いた（event は src/agents/jai/event-shape.ts と normalizer.ts、他は session-child.ts と supervisor.ts）。
// 本物と合うかは、ここでは分からない（認可済みの環境の typecheck が見る。docs/ops/ci.md）。
// center が SDK を依存に持たなくなったら、この file と prepare.mjs の境界の処理は消してよい。

type Run<T extends string, F = object> = { type: T; runId: string; seq: number } & F;
type Sub = { subrunId?: string };
type Tool = Sub & { toolUseID: string; toolName: string };

export type JaiEvent =
  | { type: "query.ready"; sessionId: string }
  | Run<"run.started", { inputIds: string[] }>
  | Run<"input.delivered", { inputId: string }>
  | Run<"turn.started", Sub & { turnId: string }>
  | Run<"text.delta", Sub & { turnId: string; text: string }>
  | Run<"tool.requested", Tool>
  | Run<"approval.required", Tool>
  | Run<"tool.started", Tool>
  | Run<"tool.finished", Sub & { toolUseID: string; outcome: "ok" | "error" | "denied" | "unknown" }>
  | Run<"subrun.started", { subrunId: string; role: string }>
  | Run<"subrun.finished", { subrunId: string; role: string }>
  | Run<"checkpoint.saved">
  | Run<"run.completed", { text: string }>
  | Run<"run.failed", { errors: string[] }>
  | Run<"run.cancelled">
  | Run<"run.limitReached", { limit: string }>;

export type PermissionResult =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message: string };

export type McpStdioServerConfig = { command: string; args?: string[]; env?: Record<string, string> };

export type UserInput = { id: string; text: string; delivery?: "next" };

export type Options = {
  agent: string;
  model?: string;
  systemPrompt?: string;
  project?: string;
  cwd?: string;
  builtinTools?: boolean;
  mcpServers?: Record<string, McpStdioServerConfig>;
  subagents?: Record<string, never>;
  resume?: string;
  abortController?: AbortController;
  stderr?: (data: string) => void;
  canUseTool?: (
    toolName: string,
    input: Record<string, unknown>,
    extra: { signal: AbortSignal; toolUseID: string; runId?: string; subrunId?: string; preview: string },
  ) => Promise<PermissionResult>;
};

export interface Query extends AsyncIterable<JaiEvent> {
  close(): void;
  interrupt(): Promise<void>;
  setModel(model?: string): Promise<void>;
}

export function query(params: { prompt: AsyncIterable<UserInput>; options: Options }): Query;
