/**
 * JAI の設定画面の項目（記述表 options）。
 * 橋（jai-host）は選択肢を返す口を持たないので、自由入力（choices: null）。
 */
import { MODEL_OPTION, type AgentOptionSpec } from "../descriptor.js";

/** agentConfig の鍵: JAI の agent の id（start の config.agent。必須）。 */
export const JAI_AGENT_KEY = "agent";
/** agentConfig の鍵: Studio の project。 */
export const JAI_PROJECT_KEY = "project";

export const JAI_OPTIONS: readonly AgentOptionSpec[] = [
  MODEL_OPTION,
  { key: JAI_AGENT_KEY, label: "agent", kind: "text", choices: null, help: "JAI の agent の id（必須）", applies: "next-launch" },
  { key: JAI_PROJECT_KEY, label: "project", kind: "text", choices: null, help: "Studio の project の名前。空 = 利用者の key で話す", applies: "next-launch" },
];
