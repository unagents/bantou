import { createMessengerClient } from "@unagents/messenger-client";
import type { MessengerClient } from "@unagents/messenger-client";

export type { MessengerClient };
/** agent-messenger の client の作り方（テストで差し替える）。 */
export type CreateMessengerClient = typeof createMessengerClient;

/** client を作る（接続はしない）。log は broker の版の読み取り（noteLog）と、`messenger: ` を付けた log の両方へ渡す。 */
export function createServerClient(o: { createClient?: CreateMessengerClient; name: string; summary: string; noteLog: (m: string) => void; log: (msg: string) => void }): MessengerClient {
  // 接続先は agent-messenger の通常の解決（env → config → UDP 発見 → ローカル fallback）に任せる。
  // broker は同じ名前の登録を断らない（同じ pid・同じ hostname の古い登録だけ外す）。SIGKILL 等で落ちた前の登録は heartbeat の期限（60〜90 秒）まで表に残り、その間は同じ名前が並ぶ（center は名前を peer の id に解決して送る）。
  return (o.createClient ?? createMessengerClient)({
    name: o.name,
    summary: o.summary,
    autoStartBroker: false,
    log: (m) => {
      o.noteLog(m);
      o.log(`messenger: ${m}`);
    },
  });
}

/**
 * client.send を、同じ object の上で包む（送信の成否を watchSend へ知らせる）。包む前の send を返す。
 * 呼ぶ側は呼ぶ時点の client.send を引くので、包んだ後の送信は全部ここを通る。返した send は通らない。
 */
export function wrapClientSend(client: MessengerClient, watchSend: (ok: boolean, e?: unknown) => void): MessengerClient["send"] {
  const rawSend = client.send.bind(client);
  client.send = async (...args: Parameters<typeof rawSend>) => {
    try {
      const r = await rawSend(...args);
      watchSend(true);
      return r;
    } catch (e) {
      watchSend(false, e);
      throw e;
    }
  };
  return rawSend;
}

/** 接続して、protocolDir が在れば protocol を登録する。登録したら true。connect / setProtocol の例外はそのまま投げる。 */
export async function connectServerClient(client: MessengerClient, o: { name: string; protocolDir?: string; log: (msg: string) => void }): Promise<boolean> {
  await client.connect();
  o.log(`peer 登録: name=${o.name} id=${client.peer.id}`);
  if (o.protocolDir) {
    const info = await client.setProtocol(o.protocolDir);
    o.log(`protocol 登録: ${info.name}@${info.version} hash=${info.hash} dir=${o.protocolDir}`);
    return true;
  }
  o.log("protocol 未指定のため登録しない（名前待受のみ）");
  return false;
}

/** protocol の登録を外す。失敗は log に残して続ける。 */
export async function unsetServerProtocol(client: MessengerClient, log: (msg: string) => void): Promise<void> {
  await client.unsetProtocol().then(
    () => log("protocol 解除"),
    (e: unknown) => log(`protocol 解除失敗: ${e instanceof Error ? e.message : String(e)}`),
  );
}
