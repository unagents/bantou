/**
 * JAI の SDK（非公開の package）との境目の型。center が渡す物・読む物だけを、center の側の言葉で書く。
 * SDK は公開の依存に無く、型の宣言も repo に入れない。SDK の宣言とのずれは、SDK を置いた host で `node --import tsx scripts/jai-sdk-check.ts` が見る。
 * event の項目は、形の確かめ（event-shape.ts）と読む側（normalizer.ts・supervisor.ts）が使う物だけ。
 */

/** center が SDK に渡す MCP の定義。SDK 0.2.0 の McpStdioServerConfig・McpHttpServerConfig（Streamable HTTP）に合わせる。SSE は SDK が受けない。 */
export type JaiStdioMcpServer = { type?: "stdio"; command: string; args?: string[]; env?: Record<string, string> };
export type JaiHttpMcpServer = { type?: "http"; url: string; headers?: Record<string, string> };
export type JaiMcpServer = JaiStdioMcpServer | JaiHttpMcpServer;

/** 会話を始める時に渡す物のうち、JSON で子 process へ渡せる物。 */
export type JaiStartOptions = {
  agent: string;
  model?: string;
  systemPrompt?: string;
  /** 追加の指示。system prompt の後ろに付き、main とサブエージェントの両方に毎回届く（履歴には残らない）。 */
  instructions?: string;
  project?: string;
  cwd?: string;
  builtinTools?: boolean;
  mcpServers?: Record<string, JaiMcpServer>;
  subagents?: Record<string, never>;
  /** 続きにする会話の id。 */
  resume?: string;
  /** SDK の許可の mode。無指定は SDK の既定（ask）。 */
  mode?: "ask" | "auto" | "readOnly";
};

/** 道具の許可の答え。 */
export type PermissionResult = { behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string };
/** 道具の許可の問いに付く物。 */
export type JaiPermissionContext = { signal: AbortSignal; toolUseID: string; runId: string; subrunId?: string; preview: string };

/** 子 process の中で足す物（関数・process 内の物）を含む、query() の options。 */
export type JaiQueryOptions = JaiStartOptions & {
  abortController: AbortController;
  stderr: (data: string) => void;
  canUseTool: (toolName: string, input: Record<string, unknown>, extra: JaiPermissionContext) => Promise<PermissionResult>;
};

export type JaiUserInput = { id: string; text: string; delivery: "next" };

type Run = { runId: string; seq: number };
type Sub = { subrunId?: string };
export type JaiEvent =
  | { type: "query.ready"; sessionId: string }
  | (Run & (
      | { type: "run.started"; inputIds: string[] }
      | { type: "input.delivered"; inputId: string }
      | ({ type: "turn.started"; turnId: string } & Sub)
      | ({ type: "text.delta"; turnId: string; text: string } & Sub)
      | ({ type: "tool.requested" | "approval.required" | "tool.started"; toolUseID: string; toolName: string } & Sub)
      | ({ type: "tool.finished"; toolUseID: string; outcome: string } & Sub)
      | { type: "subrun.started" | "subrun.finished"; subrunId: string; role: string }
      | { type: "checkpoint.saved" }
      | { type: "run.completed"; text: string }
      | { type: "run.failed"; errors: string[] }
      | { type: "run.cancelled" }
      | { type: "run.limitReached"; limit: string }
    ));

/** 動いている会話。 */
export interface JaiQuery extends AsyncIterable<JaiEvent> {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<unknown>;
  /** 使用量（読むのは context-usage.ts だけ。欄の形はそこに書く）。 */
  getUsage?(): Promise<unknown>;
  close(): void;
}

/** SDK の module のうち、center が呼ぶ口。 */
export interface JaiSdkModule {
  query(input: { prompt: AsyncIterable<JaiUserInput>; options: JaiQueryOptions }): JaiQuery;
}
