import type { InboundMessage } from "@unagents/messenger-client";
import type { MessengerClient } from "./client";

/** 届いた message を処理へ渡す口。実行中の処理を持ち、stop が待てるようにする。 */
export interface Inbound {
  /** client に受け口を登録する（connect の前に呼ぶ。connect の途中で届く物も受ける）。 */
  attach(client: MessengerClient): void;
  /** 今の時点で実行中の処理が全部終わるのを待つ（呼んだ後に増えた分は待たない）。 */
  settle(): Promise<unknown>;
}

export function createInbound(o: { handle: (m: InboundMessage) => Promise<void>; accepting: () => boolean; log: (msg: string) => void }): Inbound {
  // 実行中の指示。claude の実行は数分かかるので全体は直列にしない
  const inflight = new Set<Promise<void>>();
  return {
    attach(client) {
      client.onMessage((m) => {
        if (!o.accepting()) return;
        const p: Promise<void> = o
          .handle(m)
          .catch((e: unknown) => o.log(`エラー: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => inflight.delete(p));
        inflight.add(p);
      });
    },
    settle: () => Promise.allSettled([...inflight]),
  };
}
