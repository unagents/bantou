import type { DispatchDeps } from "../dispatcher";

/**
 * 送り主へ JSON を返す。失敗は log に残して握る。成功した時だけ onSent を呼ぶ（送信の後の log に使う）。
 * 返り値: 送れたら true。
 */
export async function replyJson(d: DispatchDeps, sender: string, body: unknown, onSent?: () => void): Promise<boolean> {
  try {
    await d.replyToSender(sender, JSON.stringify(body));
    onSent?.();
    return true;
  } catch (e) {
    d.log(`返信失敗: to=${sender} ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
