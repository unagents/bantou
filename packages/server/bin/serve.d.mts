export interface ServePrep {
  /** agent-messenger に登録する名前。 */
  name: string;
  /** 登録の summary（`<hostname> <workspace>`）。 */
  summary: string;
}
export function prepareServe(opts: { configPath: string; workspace: string; optionPrefix?: string; machineId?: () => string }): ServePrep;
export function messengerEnv(prep: ServePrep): { NUXT_MESSENGER_NAME: string; NUXT_MESSENGER_SUMMARY: string };
export function startBrokerThenNitro<B>(steps: { startBroker: () => Promise<B>; publish: (broker: B) => void; importNitro: () => Promise<unknown> }): Promise<void>;
