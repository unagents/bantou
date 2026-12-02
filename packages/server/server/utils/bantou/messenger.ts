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
  /** message を受け取れる broker に繋がるまで待つ（繋がっていれば即）。繋がらなければ投げる。答えは log 用の broker の説明。 */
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

/** @unagents/messenger-nuxt の useMessenger() の、口が使う分（テストで差し替える）。 */
export interface MessengerApiLike {
  send(to: string, text: string, delivery?: "pull" | "push", meta?: MessageMeta): Promise<unknown>;
  setProtocol(repo: string): Promise<ProtocolRegistration>;
  unsetProtocol(name?: string): Promise<void>;
  checkMessages(): Promise<InboundMessage[]>;
  /** version は broker の /health の版（答えが無ければ ""）。 */
  getBroker(): Promise<{ url: string; id: string; version: string }>;
}

/** message を受け取れる broker の最低の版（/events が在る版。client 0.13 はこれより古い broker から受け取らない）。 */
export const MIN_RECEIVABLE_BROKER = "0.13.0";

/**
 * 繋がった broker から受け取れない訳（受け取れるなら null）。
 * client 0.13 は /events の無い broker（0.12 以下）に登録までは通るが、message を取りに行かない。
 */
export function unreceivableReason(version: string): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) return version === "" ? "broker の版が分からない（/health が答えない）" : `broker の版が読めない（${version}）`;
  const [min0, min1, min2] = MIN_RECEIVABLE_BROKER.split(".").map(Number) as [number, number, number];
  const v = [Number(m[1]), Number(m[2]), Number(m[3])] as const;
  const older = v[0] !== min0 ? v[0] < min0 : v[1] !== min1 ? v[1] < min1 : v[2] < min2;
  return older ? `broker が古い（/events が無い。${MIN_RECEIVABLE_BROKER} 以上が要る）ので message を受け取れない` : null;
}

export interface NitroPortOptions {
  /** 登録する名前（runtimeConfig.messenger.name。bin が決める）。 */
  name: string;
  /** useMessenger（module の client。呼ぶたびに今の物を返す）。 */
  api: () => MessengerApiLike;
  /** hook `messenger:message` に付ける。外す関数を返す（nitro.hooks.hook）。 */
  listen: (handler: (m: InboundMessage) => void) => () => void;
  log: (m: string) => void;
  /** 受け取れる broker に繋がるのを待つ上限（ms）。越えたら waitConnected が投げる（起動しない）。 */
  connectTimeoutMs?: number;
  /** 繋がっていない時に聞き直す間（ms）。 */
  retryMs?: number;
}

/** 覚えておく受信済みの message id の数（hook と checkMessages の両方から来た物を 1 回にする）。 */
const SEEN_MAX = 1000;

/**
 * @unagents/messenger-nuxt（module の client・hook `messenger:message`・useMessenger）を口にする。
 * client の作成・broker の解決と接続（再試行）・名前の登録・close の hook での解除は module が行う。
 *
 * 受信: hook を付けるのは daemon が受けられる様になってから（onMessage）。それまでに来た物は、module が hook の無い間は
 * ack せずに client / broker に残す（pull）ので、付けて繋がった後に checkMessages で取り出して同じ handler に渡す
 * （「入れ替え中に届いた物は捨てずに持ち直す」と同じ考え: 受けられない間は持っておき、受けられる様になってから処理する）。
 * hook と checkMessages の両方から同じ物が来ても、message id で 1 回にする。
 */
export function nitroPort(o: NitroPortOptions): MessengerPort {
  const timeoutMs = o.connectTimeoutMs ?? 60_000;
  const retryMs = o.retryMs ?? 1000;
  let connected: Promise<string> | undefined;
  const waitConnected = (): Promise<string> => {
    connected ??= (async () => {
      const end = Date.now() + timeoutMs;
      let last = "";
      let logged = "";
      for (;;) {
        try {
          // useMessenger は繋がるまで待つ（module の ready。10 秒で "Not connected to broker yet" を投げる）
          const b = await o.api().getBroker();
          // 登録が通っても、受け取れない broker（/events の無い 0.12 以下）なら繋がったとしない（ready にしない）。
          // client は受け取れない broker から別の broker を探し直すので、上限まで聞き直す
          const why = unreceivableReason(b.version);
          if (why === null) return `broker=${b.url} id=${b.id} version=${b.version}`;
          last = `broker=${b.url} version=${b.version || "?"}: ${why}`;
          if (last !== logged) {
            o.log(`受け取れない broker に繋がっている: ${last}`);
            logged = last;
          }
        } catch (e) {
          last = e instanceof Error ? e.message : String(e);
        }
        if (Date.now() >= end) throw new Error(`受け取れる broker に繋がらない（${timeoutMs}ms）: ${last}`);
        await new Promise((r) => setTimeout(r, retryMs));
      }
    })();
    return connected;
  };
  return {
    name: o.name,
    send: async (to, text, delivery, meta) => {
      await o.api().send(to, text, delivery, meta);
    },
    setProtocol: (dir) => o.api().setProtocol(dir),
    unsetProtocol: () => o.api().unsetProtocol(),
    waitConnected,
    onMessage: (handler) => {
      const seen = new Set<number>();
      const deliver = (m: InboundMessage): void => {
        if (seen.has(m.id)) return;
        seen.add(m.id);
        if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as number);
        handler(m);
      };
      const off = o.listen(deliver);
      // hook を付ける前に届いて残っている物を取り出す（取り出した物は ack 済みなので、外した後でも handler に渡す）
      void waitConnected()
        .then(() => o.api().checkMessages())
        .then((ms) => {
          if (ms.length > 0) o.log(`受信を付ける前に届いていた message: ${ms.length} 件`);
          for (const m of ms) deliver(m);
        })
        .catch((e: unknown) => o.log(`受信を付ける前の message を取り出せない: ${e instanceof Error ? e.message : String(e)}`));
      return off;
    },
  };
}
