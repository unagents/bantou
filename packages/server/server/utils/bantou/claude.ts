import type { ChildProcess } from "node:child_process";
import { killGroup as killGroupShared } from "@agent-hand/bantou-agent-bridge/runtime/process";

import {
  type RunMode,
  type ClaudeRunOptions,
  CLOSE_GRACE_MS,
  type ResultUsage,
  type ClaudeRunResult,
  WORKER_DISABLED_PLUGINS,
  WORKER_SETTING_SOURCES,
  buildWorkerSettings,
  buildClaudeArgs,
  readResultEnvelope,
  readResultDetails,
} from "@agent-hand/bantou-agent-bridge/plugins/claude";

export {
  type RunMode,
  type ClaudeRunOptions,
  CLOSE_GRACE_MS,
  type ResultUsage,
  type ClaudeRunResult,
  WORKER_DISABLED_PLUGINS,
  WORKER_SETTING_SOURCES,
  buildWorkerSettings,
  buildClaudeArgs,
  readResultEnvelope,
  readResultDetails,
};

/**
 * 子へ signal を送る。子は detached（setsid、pgid = pid）で起動するので process group ごと送り、
 * 孫まで止める。group が無い・pid が無い場合は子 1 本へ送る。
 */
export function killGroup(child: Pick<ChildProcess, "pid" | "kill">, signal: NodeJS.Signals): void {
  killGroupShared(child, signal, { mode: "strict" });
}

export { runClaude } from "@agent-hand/bantou-agent-bridge/plugins/claude";
