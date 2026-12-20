/** 削除の引き継ぎが変える記録の項目（読み直しで戻る時は、これだけを file から取り込む。それ以外は手元の値を正とする）。 */
export const HANDOVER_KEYS = ["agentId", "agent", "modelId", "previousSessions", "unassignedBy", "modelOverride", "conversationId", "sleeping", "turnCut"] as const;
/** 引き継ぎが動かしたかを見分ける項目。 */
export const HANDOVER_MOVE_KEYS = ["agentId", "agent", "unassignedBy", "previousSessions"] as const;
