/**
 * JAI の起動の組み立て。
 * 橋（jai-host）へ渡す物は argv ではなく start の frame に載る。本体は起動の組み立て（LaunchPlan の command・args）だけを会話の作り方へ運ぶので、
 * start の中身を args に `--bantou-start <JSON>` として入れ、会話の作り方（conversation.ts）が拾い直す。この引数は橋の argv には渡さない。
 * 鍵の実値は env だけ（MCP の定義は env の名前の参照のまま）。display には指示・MCP の中身を出さない。
 * 許可の方式は橋に口が無いので運ばない。
 */
import type { LaunchInput, LaunchPlan } from "../types.js";
import { JAI_AGENT_KEY, JAI_PROJECT_KEY } from "./options.js";
import type { JaiStartParams } from "./supervisor.js";

export const JAI_START_FLAG = "--bantou-start";

/** center の MCP 窓口のうち、JAI に付けない物（messenger は center の身代わりが受ける。能力 messenger = stand-in）。 */
export const JAI_EXCLUDED_MCP: readonly string[] = ["bantou-messenger"];

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** start の中身を、起動の組み立ての args にする。 */
export function jaiLaunchArgs(start: JaiStartParams): string[] {
  return [JAI_START_FLAG, JSON.stringify(start)];
}

/** 起動の組み立ての args から start の中身を拾い直す。無い・読めない時は空。投げない。 */
export function jaiStartFromArgs(args: readonly string[] | undefined): JaiStartParams {
  const i = args ? args.indexOf(JAI_START_FLAG) : -1;
  const raw = i >= 0 ? args?.[i + 1] : undefined;
  if (raw === undefined) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRec(v)) return {};
  const str = (k: string): string | undefined => {
    const x = v[k];
    return typeof x === "string" && x !== "" ? x : undefined;
  };
  const agent = str("agent");
  const model = str("model");
  const project = str("project");
  const instructions = str("instructions");
  const mcp = isRec(v.mcp) && Object.keys(v.mcp).length > 0 ? v.mcp : undefined;
  return { ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(project ? { project } : {}), ...(instructions ? { instructions } : {}), ...(mcp ? { mcp } : {}) };
}

/** LaunchInput から start の中身を作る（system 指示と利用者の追加指示は 1 つの instructions にする）。 */
export function jaiStartOf(input: LaunchInput): JaiStartParams {
  const instructions = [input.systemInstructions, input.userInstructions].filter((s): s is string => typeof s === "string" && s.trim() !== "").join("\n\n");
  const mcp = Object.fromEntries(Object.entries(input.mcp).filter(([name]) => !JAI_EXCLUDED_MCP.includes(name)));
  const agent = input.agentConfig?.[JAI_AGENT_KEY];
  const project = input.agentConfig?.[JAI_PROJECT_KEY];
  return {
    ...(typeof agent === "string" && agent !== "" ? { agent } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(typeof project === "string" && project !== "" ? { project } : {}),
    ...(instructions ? { instructions } : {}),
    ...(Object.keys(mcp).length > 0 ? { mcp } : {}),
  };
}

export function buildJaiLaunch(input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): LaunchPlan {
  const start = jaiStartOf(input);
  return {
    command: exe.path,
    args: jaiLaunchArgs(start),
    env: { ...baseEnv, ...input.configEnv, ...input.secretEnv },
    display: [exe.path, ...(start.agent ? ["agent=" + start.agent] : []), ...(start.model ? ["model=" + start.model] : [])],
    hasInstructions: typeof input.userInstructions === "string" && input.userInstructions.trim() !== "",
  };
}
