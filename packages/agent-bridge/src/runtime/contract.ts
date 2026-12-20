import type { AttachmentRef, RuntimeEvent } from "./events.ts";
import type { RunErrorCode } from "./errors.ts";
import type { AgentManifest } from "./manifest.ts";

/** host に依る物は全部ここから注入する（plugin は fs・child_process・console を直接使わない）。 */
export type HostFs = {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  exists(path: string): Promise<boolean>;
};
export type CliProcess = {
  stdout: AsyncIterable<string>;
  write(data: string): Promise<void>;
  kill(): Promise<void>;
  exited: Promise<number>;
};
export type CliLauncher = { launch(cmd: string, args: string[], opts: { cwd: string; env?: Record<string, string> }): Promise<CliProcess> };
export type AgentLogger = { debug(m: string, f?: unknown): void; info(m: string, f?: unknown): void; warn(m: string, f?: unknown): void; error(m: string, f?: unknown): void };
export type CredentialAdapter = { resolve(profileRef: string): Promise<{ env: Record<string, string> } | null> };
/** 許可の問い。signal は問いの取り消し。plugin が問いごとに作り、run の終了（close・abort・終端）で abort する（plugin の責任。包みは代行できない）。mode が interactive の問いだけ host に届き、それ以外は runtime の包みが deny する。 */
export type ApprovalRequest = { askId: string; toolName: string; input: unknown; mode: RunMode; signal: AbortSignal };
export type ApprovalDecision = { decision: "allow" | "deny"; reason?: string };
export type ToolApproval = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export type AgentDeps = {
  fs: HostFs; cli: CliLauncher; logger: AgentLogger; credentials: CredentialAdapter; approval: ToolApproval;
  /** host が実行 file の場所を決める口。null は見つからない。無ければ plugin の今の探し方。 */
  resolveExecutable?(name: string): Promise<string | null>;
};

export type ProbeHost = { platform: string; env: Record<string, string | undefined> };
/** 使えない理由は結果の error と同じ code。 */
export type ProbeResult = { available: true; version?: string } | { available: false; code: RunErrorCode; reason: string };

export type RunMode = "interactive" | "worker";
/**
 * mode は今の permissionMode の値（"default" / "acceptEdits" / "bypassPermissions" / "plan" など）をそのまま運ぶ。
 * 値の意味は plugin が決める。sandbox: undefined = plugin の既定。
 */
export type PermissionPolicy = { mode: string; allowedTools?: string[]; disallowedTools?: string[]; sandbox?: boolean };
export type RunInput = { text: string; attachments?: AttachmentRef[] };

/** provider に依らない MCP server の定義。claude の JSON・codex の TOML への変換は plugin がする。 */
export type McpServerDef =
  | { name: string; type: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { name: string; type: "http" | "sse"; url: string; headers?: Record<string, string> };

/** plugin ごとの型付きの追加。今の互換の為の物だけを置く。 */
export type ProviderOptions = { claude?: { extraArgs?: string[]; workerArgs?: string[] } };

/** process の知らせ。onExit は「同期で、ちょうど 1 回、終端の event より前」（包みが守る）。onSpawn の無い run では呼ばれない。終端の後の onSpawn・onExit は host へ届けない（logger に残す）。 */
export type RunHooks = {
  onSpawn?(proc: { pid: number; pgid: number }): void;
  onExit?(): void;
  /** log の生の行（provider の stdout の 1 行） */
  onRawLine?(line: string): void;
};

export type RunRequest = {
  mode: RunMode;
  cwd: string;
  profileRef: string;
  /** 解決済みの provider の値。catalog とは突き合わせない。null = 古い記録で指定が無い（provider の既定に任せる） */
  modelValue: string | null;
  /** 呼ぶ側が filter 済み。plugin は足し引きしない */
  env: Record<string, string>;
  /** 追加の指示（system prompt の後ろ） */
  instructions?: string;
  mcpServers?: McpServerDef[];
  /** JSON schema（worker の構造化の結果）。 */
  outputSchema?: Record<string, unknown>;
  permissionPolicy: PermissionPolicy;
  /** 続きから始める時の provider の会話の id */
  resumeRef?: string;
  /** 新しく始める時に使う会話の id（provider が指定を受けられる時） */
  newSessionId?: string;
  timeoutMs?: number;
  closeGraceMs?: number;
  providerOptions?: ProviderOptions;
  hooks?: RunHooks;
  input: RunInput;
};

export type AgentHandle = {
  events: AsyncIterable<RuntimeEvent>;
  send(input: RunInput): Promise<void>;
  interrupt(): Promise<void>;
  /** 使えない plugin は AgentRuntimeError("unsupported_operation") */
  setModel(modelValue: string | null): Promise<void>;
  close(): Promise<void>;
};

export type AgentInstance = {
  probe(host: ProbeHost): Promise<ProbeResult>;
  start(request: RunRequest, signal: AbortSignal): AgentHandle;
};

/** 固定 registry に載る物。`create(deps)` が実行の入口。 */
export type AgentPlugin = { manifest: AgentManifest; create(deps: AgentDeps): AgentInstance };
