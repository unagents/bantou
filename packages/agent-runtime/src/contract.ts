import type { AttachmentRef, RuntimeEvent } from "./events.ts";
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
export type ToolApproval = { request(req: { askId: string; toolName: string; input: unknown }): Promise<"allow" | "deny"> };

export type AgentDeps = { fs: HostFs; cli: CliLauncher; logger: AgentLogger; credentials: CredentialAdapter; approval: ToolApproval };

export type ProbeHost = { platform: string; env: Record<string, string | undefined> };
export type ProbeResult = { available: true; version?: string } | { available: false; reason: string };

export type RunMode = "interactive" | "worker";
export type PermissionPolicy = { mode: "ask" | "auto-allow" | "deny"; allowedTools?: string[] };
export type RunInput = { text: string; attachments?: AttachmentRef[] };

export type RunRequest = {
  mode: RunMode;
  cwd: string;
  profileRef: string;
  modelValue: string;
  instructions?: string;
  permissionPolicy: PermissionPolicy;
  resumeRef?: string;
  input: RunInput;
};

export type AgentHandle = {
  events: AsyncIterable<RuntimeEvent>;
  send(input: RunInput): Promise<void>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
};

export type AgentInstance = {
  probe(host: ProbeHost): Promise<ProbeResult>;
  start(request: RunRequest, signal: AbortSignal): AgentHandle;
};

/** 固定 registry に載る物。`create(deps)` が実行の入口。 */
export type AgentPlugin = { manifest: AgentManifest; create(deps: AgentDeps): AgentInstance };
