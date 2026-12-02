/**
 * 呼び出し元 client の素性（鍵の種類）。http.ts が認証した結果を、同じ request の GraphQL の context へ渡す。
 * 承認の確定・取り消し（docs/design/approval-via-center.md 8.1・8.2）は kind = desktop の時だけ呼べる。
 * 素性が無い（認証を通っていない・test が直接呼んだ）時は、確定を呼べない側（fail closed）。
 */
import type { IncomingMessage } from "node:http";
import type { KeyKind } from "./client-keys.js";

export interface ClientIdentity {
  kind: KeyKind;
  /** 記録に残す識別（token / launcher / key-<hash の先頭>）。秘密ではない。 */
  id: string;
}

// 書くのは Nitro の側（http-handlers.ts の認証）、読むのは GraphQL の handler。両者は別々に bundle された写しで動く事がある
// （test が src から作った handler を、.output の route が呼ぶ）ので、表は process で 1 つ（Symbol.for の key で globalThis に置く）
const IDENTITIES_KEY = Symbol.for("bantou.center.clientIdentities");
const g = globalThis as unknown as Record<symbol, WeakMap<IncomingMessage, ClientIdentity> | undefined>;
const identities: WeakMap<IncomingMessage, ClientIdentity> = (g[IDENTITIES_KEY] ??= new WeakMap<IncomingMessage, ClientIdentity>());

export const setClientIdentity = (req: IncomingMessage, who: ClientIdentity): void => void identities.set(req, who);
export const clientIdentityOf = (req: IncomingMessage): ClientIdentity | undefined => identities.get(req);
