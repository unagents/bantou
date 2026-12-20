/**
 * JAI の設定画面の項目（記述表 options）。ほかの agent と同じく model だけ。
 * SDK は選択肢を返す口を持たないので、自由入力（choices: null）。
 */
import { MODEL_OPTION, type AgentOptionSpec } from "../descriptor.js";
export { JAI_DEFAULT_AGENT_ID } from "@agent-hand/bantou-agent-bridge/plugins/jai";

export const JAI_OPTIONS: readonly AgentOptionSpec[] = [MODEL_OPTION];
