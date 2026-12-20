/** interactive・run が共有する物: 依存の型、非同期の queue、失敗の分類、session の組み立て。 */
import type { AgentDeps, McpServerDef, RunRequest } from "@agent-hand/bantou-agent-runtime";
import type { RunErrorCode } from "@agent-hand/bantou-agent-runtime";
import type { RuntimeEvent } from "@agent-hand/bantou-agent-runtime/events";
import type { NormalizedOutput } from "@agent-hand/bantou-agent-runtime/normalize";
import { JAI_DEFAULT_AGENT_ID } from "./options.js";
import type { JaiSdkDriverOptions, JaiSdkDriver } from "./sdk-driver.js";
import type { JaiSessionLaunch } from "./session-launch.js";
import { createJaiSession, type JaiApprovalAnswer, type JaiSession, type JaiSessionOptions } from "./session.js";

/** 実行子の起こし方と、test で差し替える口。 */
export type JaiRunDeps = {
  agent: AgentDeps;
  launch: JaiSessionLaunch;
  driverFactory?: (o: JaiSdkDriverOptions) => JaiSdkDriver;
  readyTimeoutMs?: number;
  turnStartTimeoutMs?: number;
};

export class EventQueue {
  private q: RuntimeEvent[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(e: RuntimeEvent): void {
    if (this.closed) return;
    this.q.push(e);
    this.wake?.();
  }
  end(): void {
    this.closed = true;
    this.wake?.();
  }
  readonly events: AsyncIterable<RuntimeEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<RuntimeEvent>> => {
        while (true) {
          const e = this.q.shift();
          if (e) return { value: e, done: false };
          if (this.closed) return { value: undefined, done: true };
          await new Promise<void>((r) => (this.wake = r));
          this.wake = null;
        }
      },
    }),
  };
}

/** 正規化器の出力 → 契約の event（進行中の差分は契約に無いので捨てる。at・sessionId は host が付ける）。 */
export function toRuntime(out: NormalizedOutput): RuntimeEvent | null {
  if (out.type !== "event") return null;
  const { at: _at, sessionId: _s, ...body } = out.event;
  return body as RuntimeEvent;
}

/** 起動の失敗の文（"start: <code> <message>"）→ 契約の code。文はそのまま載せる（別の認証・model に替えない）。 */
export function classifyStartFailure(message: string): { code: RunErrorCode; message: string } {
  const m = message;
  if (/resumeFailed/.test(m)) return { code: "session_missing", message: m };
  if (/資格情報|credential|api key|userId|User not found|auth/i.test(m)) return { code: "auth_missing", message: m };
  if (/本体が無い|Cannot find|MODULE_NOT_FOUND|addon|spawn/i.test(m)) return { code: "executable_missing", message: m };
  if (/start: version|platform|unsupported|arch/i.test(m)) return { code: "unsupported_platform", message: m };
  if (/exited|protocol|timeout/.test(m)) return { code: "crashed", message: m };
  return { code: "provider_error", message: m };
}

/** run 中の失敗の notice（正規化器の code）→ 契約の code。 */
export const codeOfNotice = (code: string): RunErrorCode | null =>
  code === "auth_required" ? "auth_missing" : code === "jai_error" || code === "jai_limit" || code === "jai_sdk_failed" ? "provider_error" : null;

/** SDK の Options に載せる MCP（stdio だけ。他は付けない）。 */
export function stdioMcp(defs: McpServerDef[] | undefined): Record<string, { command: string; args?: string[]; env?: Record<string, string> }> {
  const out: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> = {};
  for (const d of defs ?? []) if (d.type === "stdio") out[d.name] = { command: d.command, ...(d.args ? { args: d.args } : {}), ...(d.env ? { env: d.env } : {}) };
  return out;
}

export type SessionWiring = Pick<JaiSessionOptions, "emit" | "onProcess" | "onFail" | "onStateChange" | "maxRestarts"> & { decide: JaiSessionOptions["decide"]; instructions?: string };

export function makeSession(deps: JaiRunDeps, req: RunRequest, w: SessionWiring): JaiSession {
  const env = { ...deps.launch.env, ...req.env };
  return createJaiSession({
    command: deps.launch.command,
    args: deps.launch.args,
    cwd: req.cwd,
    env,
    plan: () => ({
      options: {
        agent: JAI_DEFAULT_AGENT_ID,
        ...(w.instructions ? { systemPrompt: w.instructions } : {}),
        builtinTools: true,
        mcpServers: stdioMcp(req.mcpServers),
        subagents: {},
      },
    }),
    ...(req.modelValue ? { model: req.modelValue } : {}),
    ...(req.resumeRef ? { resumeSessionId: req.resumeRef } : {}),
    readyTimeoutMs: deps.readyTimeoutMs,
    turnStartTimeoutMs: deps.turnStartTimeoutMs,
    driverFactory: deps.driverFactory,
    log: (m) => deps.agent.logger.debug(m),
    emit: w.emit,
    decide: w.decide,
    onProcess: w.onProcess,
    onFail: w.onFail,
    onStateChange: w.onStateChange,
    maxRestarts: w.maxRestarts,
  });
}

export const denyAll = async (): Promise<JaiApprovalAnswer> => ({ decision: "deny", reason: "worker run: approval is not available" });
