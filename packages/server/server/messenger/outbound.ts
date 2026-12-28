import { MESSENGER_PROTOCOL, PROTOCOL_NAME } from "@agent-hand/bantou-protocol";
import { peerHeardAfter } from "../stores/outbox";
import type { MessengerClient } from "./client";

/** center へ返す protocol の message に付ける messenger の meta（bantou protocol の登録と同じ値）。 */
export const REPLY_META = { protocol: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version };

/**
 * server からの送信。経路ごとに、停止中の扱い・meta・戻り値・再接続の検出に入るかが違うので、1 つにまとめない。
 * client は呼ぶ時点の物を引く（接続の前に作り、接続の後に使う）。rawSend は send を包む前の物（無ければ今の send）。
 */
export interface Outbound {
  /** center への聞き直し（center-info、center 無し）。停止中は reject。meta 付き。 */
  askCenterInfo(to: string): Promise<unknown>;
  /** カタログの照会。停止中は投げる。meta 付き。再接続の検出に入れない（包む前の send で出す）。 */
  queryCatalog(to: string, text: string): Promise<void>;
  /** 送信箱 → cap。停止中は投げる。meta 無し。届いた peer の id を返す。 */
  outboxSend(to: string, text: string): Promise<{ to_id: string | undefined }>;
  /** 送った後に、相手の peer が生きているか（listPeers）。 */
  peerAlive(id: string, sentAt: number): Promise<boolean>;
  /** cap への直接の送信（worker の知らせ・launch の断り）。停止中でも送る。meta 無し。 */
  sendToCap(to: string, body: unknown): Promise<void>;
  /** 送ってきた名前への返信。停止中でも送る。meta 付き。 */
  replyToSender(to: string, text: string): Promise<void>;
}

export function createOutbound(o: { client: () => MessengerClient; rawSend: () => MessengerClient["send"] | undefined; isClosing: () => boolean }): Outbound {
  return {
    askCenterInfo: (to) => (o.isClosing() ? Promise.reject(new Error("停止中")) : o.client().send(to, JSON.stringify({ protocol: PROTOCOL_NAME, callType: "status", order: "center-info" }), "pull", REPLY_META)),
    queryCatalog: async (to, text) => {
      if (o.isClosing()) throw new Error("停止中");
      // 再接続の検出に入れないため、watch を掛ける前の send で出す
      await (o.rawSend() ?? o.client().send.bind(o.client()))(to, text, "pull", REPLY_META);
    },
    outboxSend: async (to, text) => {
      if (o.isClosing()) throw new Error("停止中");
      const r = (await o.client().send(to, text, "pull")) as { to_id?: string };
      return { to_id: r?.to_id };
    },
    peerAlive: async (id, sentAt) => peerHeardAfter((await o.client().listPeers("all")) as Array<{ id?: string; last_seen?: string }>, id, sentAt),
    sendToCap: async (to, body) => {
      await o.client().send(to, JSON.stringify(body), "pull");
    },
    replyToSender: async (to, text) => {
      await o.client().send(to, text, "pull", REPLY_META);
    },
  };
}
