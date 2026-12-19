/**
 * JAI の設定画面の項目（記述表 options）。ほかの agent と同じく model だけ。
 * 橋（jai-host）は選択肢を返す口を持たないので、自由入力（choices: null）。
 */
import { MODEL_OPTION, type AgentOptionSpec } from "../descriptor.js";

/**
 * 会話する JAI の agent の id（jai-tui の既定 = JAPAN AI CHAT）。今はこの 1 つに固定し、設定の欄も config の指定も持たない。
 * 後で選べるようにする時は、欄を戻してこの値を既定値に回す（橋へ渡す JaiStartParams.agent は残してある）。
 * Studio の project も欄・config とも持たない（渡さない = 利用者の key で話す）。
 */
export const JAI_DEFAULT_AGENT_ID = "dd9382f2-7e37-44fa-92ad-b73be6fe2e08";

export const JAI_OPTIONS: readonly AgentOptionSpec[] = [MODEL_OPTION];
