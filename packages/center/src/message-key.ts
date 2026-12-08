/**
 * messenger の message の重複除きの鍵（この 1 か所で作る）。
 *
 * broker は起動し直すと message の id を 1 から振り直しうる。id だけで見ると、別の message を同じ物として捨てる。
 * 鍵は messenger の id・送り手の peer id（from_id）・送った時刻（sent_at）・本文から作る。どれも broker が付けた値のままで、
 * 身代わりが受けた物（client の onMessage）・身代わりの控え・止める時の引き取り（/poll-messages・/get-buffered-messages）の全部の道で同じ。
 * 送り手の名前（from_name）は入れない: client は空の時に送り手の登録から埋めるので、道によって変わる。mode・meta も入れない。
 * 鍵は hash なので、log と file 名に出してよい（本文は出ない）。
 */
import { createHash } from "node:crypto";

/** 鍵を作る元（messenger の message。id は身代わりの側で msgId と呼ぶ所が在る）。 */
export interface KeySource {
  id?: number;
  msgId?: number;
  from_id?: string | null;
  sent_at?: string | null;
  text: string;
}

/** message の鍵（"k:" + sha256 の先頭 32 桁）。id が無い物は呼ばない（呼んだら id を -1 として作る）。 */
export function messageKey(m: KeySource): string {
  const id = typeof m.id === "number" ? m.id : typeof m.msgId === "number" ? m.msgId : -1;
  const h = createHash("sha256")
    .update(JSON.stringify([id, m.from_id ?? "", m.sent_at ?? "", m.text]))
    .digest("hex")
    .slice(0, 32);
  return `k:${h}`;
}

/** 鍵の hash の部分（file 名・log に使う）。 */
export const keyHash = (key: string): string => key.replace(/^k:/, "");
