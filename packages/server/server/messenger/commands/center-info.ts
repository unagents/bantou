import type { ServerMessage } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { rememberCenter } from "../lib/center-location";

export async function centerInfo(d: DispatchDeps, msg: Extract<ServerMessage, { order: "center-info" }>, ctx: SenderInfo): Promise<void> {
  const { from, centerName } = ctx;
  // center の居場所の知らせ（center の起動時・address の変化・聞き直しの答え）。動いている worker の tracker は次の繋ぎ直しから新しい候補を使う。答えない
  if (centerName !== undefined) {
    rememberCenter(d, centerName, msg.center);
    void d.catalog?.queryCenter(centerName, "center-info（Center の再接続）").catch((e: unknown) => d.log(`カタログの照会でエラー: ${e instanceof Error ? e.message : String(e)}`));
  } else d.log(`center-info を覚えない（送り主の名前が無い）: from=${from}`);
}
