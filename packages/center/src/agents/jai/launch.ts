/**
 * JAI の起動の組み立て。
 * SDK の子（jai-session）へ渡す物は argv ではなく start の frame に載る。start の中身は型付きの option（LaunchPlan.options）で会話の作り方（conversation.ts）へ運ぶ。
 * argv には何も入れない（以前は `--bantou-start <JSON>` に入れて拾い直していた。Issue #126 で廃止）。
 * 鍵の実値は env だけ（MCP の定義は env の名前の参照のまま）。display には指示・MCP の中身を出さない。
 * 許可の方式は橋に口が無いので運ばない。
 */
import type { LaunchInput, LaunchPlan } from "../types.js";
import type { JaiStartParams } from "./supervisor.js";

/** center の MCP 窓口のうち、JAI に付けない物（messenger は center の身代わりが受ける。能力 messenger = stand-in）。 */
export const JAI_EXCLUDED_MCP: readonly string[] = ["bantou-messenger"];

/**
 * LaunchInput から start の中身を作る（system 指示と利用者の追加指示は 1 つの instructions にする）。
 * agent と project は入れない（agent は supervisor が固定の id を使い、project は渡さない）。保存済みの agentConfig に古い鍵が残っていても読まない。
 */
export function jaiStartOf(input: LaunchInput): JaiStartParams {
  const instructions = [input.systemInstructions, input.userInstructions].filter((s): s is string => typeof s === "string" && s.trim() !== "").join("\n\n");
  const mcp = Object.fromEntries(Object.entries(input.mcp).filter(([name]) => !JAI_EXCLUDED_MCP.includes(name)));
  return {
    ...(input.model ? { model: input.model } : {}),
    ...(instructions ? { instructions } : {}),
    ...(Object.keys(mcp).length > 0 ? { mcp } : {}),
  };
}

export function buildJaiLaunch(input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): LaunchPlan {
  const start = jaiStartOf(input);
  return {
    command: exe.path,
    args: [],
    env: { ...baseEnv, ...input.configEnv, ...input.secretEnv },
    display: [exe.path, ...(start.model ? ["model=" + start.model] : [])],
    hasInstructions: typeof input.userInstructions === "string" && input.userInstructions.trim() !== "",
    options: { kind: "jai", start },
  };
}
