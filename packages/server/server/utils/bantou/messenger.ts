import type { InboundMessage, MessageMeta, MessengerClient } from "@unagents/messenger-client";

/** setProtocol の答え（log に出す分）。 */
export interface ProtocolRegistration {
  name: string;
  version: string;
  hash: string;
}

/**
 * daemon が使う agent-messenger の口。client（と接続・登録・解除）の持ち主は daemon の外（plugin・module）。
 * daemon は送る・protocol を宣言する・受信を付け外しする・接続を待つ、だけを行う。
 */
export interface MessengerPort {
  /** agent-messenger に登録する名前（持ち主が決める）。 */
  readonly name: string;
  /** 送る。delivery は常に pull（bantou は push を使わない）。meta は bantou protocol の message にだけ付ける。 */
  send(to: string, text: string, delivery: "pull", meta?: MessageMeta): Promise<void>;
  /** bantou protocol を宣言する（接続の後に呼ぶ）。 */
  setProtocol(dir: string): Promise<ProtocolRegistration>;
  /** 宣言した protocol を外す。 */
  unsetProtocol(): Promise<void>;
  /** 受信を付ける。外す関数を返す。handler は早く返す（処理は daemon が裏で進める）。 */
  onMessage(handler: (m: InboundMessage) => void): () => void;
  /** broker に繋がるまで待つ（繋がっていれば即）。繋がらなければ投げる。答えは log 用の broker の説明。 */
  waitConnected(): Promise<string>;
}

/**
 * MessengerClient を口にする（持ち主が createMessengerClient で作り、connect を始めた物）。
 * connected は持ち主の connect() の promise（失敗すれば waitConnected が投げる）。
 */
export function clientPort(client: MessengerClient, name: string, connected: Promise<void>): MessengerPort {
  // 起動を待たずに reject されても unhandled にしない（waitConnected が同じ物を投げる）
  connected.catch(() => {});
  return {
    name,
    send: async (to, text, delivery, meta) => {
      await client.send(to, text, delivery, meta);
    },
    setProtocol: (dir) => client.setProtocol(dir),
    unsetProtocol: () => client.unsetProtocol(),
    onMessage: (handler) => client.onMessage(handler),
    waitConnected: async () => {
      await connected;
      return `peer id=${client.peer.id}`;
    },
  };
}
