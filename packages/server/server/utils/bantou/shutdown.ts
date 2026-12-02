/** 終了の段（plugin が渡す）。 */
export interface ShutdownSteps {
  /** daemon の停止（受信を外す）。daemon が無ければ渡さない。 */
  stopDaemon?: () => Promise<void>;
  /** Nitro の close の hook（@unagents/messenger-nuxt がここで agent-messenger の登録を解除する）。 */
  callClose: () => Promise<void>;
  /** 内蔵 broker の停止。broker が無ければ渡さない。 */
  closeBroker?: () => Promise<void>;
}

/**
 * 終了の順: daemon.stop（受信を外す）→ close の hook（登録の解除）→ broker の停止。
 * 解除は broker が生きている間に行う（broker を先に止めると解除が届かない）。途中で投げたら、その先は行わない（呼び手が log に出す）。
 */
export async function stopInOrder(s: ShutdownSteps): Promise<void> {
  if (s.stopDaemon) await s.stopDaemon();
  await s.callClose();
  if (s.closeBroker) await s.closeBroker();
}
