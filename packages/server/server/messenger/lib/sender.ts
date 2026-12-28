import type { InboundMessage } from "@unagents/messenger-client";

/** 送り主の表し方。from はログ用、sender は返信の宛先、centerName は center の居場所の覚えの鍵。 */
export interface SenderInfo {
  from: string;
  sender: string;
  centerName: string | undefined;
}

/** message の送り主から from / sender / centerName を決める。 */
export function deriveSender(m: Pick<InboundMessage, "from_id" | "from_name">): SenderInfo {
  return {
    from: `${m.from_name}(${m.from_id})`,
    sender: m.from_name || m.from_id,
    // center の居場所の覚えの鍵は、送り主の名前だけ（名前が空の送り主の id は登録し直しで変わるので、覚えない）
    centerName: m.from_name ? m.from_name : undefined,
  };
}
