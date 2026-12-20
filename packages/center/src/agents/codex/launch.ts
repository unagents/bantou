/**
 * codex の起動の組み立て。実体は agent-bridge/src/plugins/codex/tui/launch.ts に移した。
 * center の物（MCP の変換と、指示を引数で渡せる長さの検査）をここで渡す。
 */
import { createCodexTuiLaunch } from "@agent-hand/bantou-agent-bridge/plugins/codex/tui";
import { canPassPromptAsArg } from "../../startup-prompt.js";
import type { LaunchInput, LaunchPlan } from "../types.js";
import { toCodexMcp } from "./mcp.js";

export { TERMINAL_TITLE_ITEMS, CODEX_TOOL_HINT, CODEX_STOP, guardPrompt, deliveredPrompt } from "@agent-hand/bantou-agent-bridge/plugins/codex/tui";

const launch = createCodexTuiLaunch({ toCodexMcp, canPassPromptAsArg });

export const buildCodexArgs = (input: LaunchInput, baseEnv: NodeJS.ProcessEnv): ReturnType<typeof launch.buildCodexArgs> => launch.buildCodexArgs(input, baseEnv);

/** platform = 指示を引数で渡せる長さの上限を決める OS（既定は今の OS。test が両方を確かめる）。 */
export const buildCodexLaunch = (input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<LaunchPlan> => launch.buildCodexLaunch(input, exe, baseEnv, platform);
