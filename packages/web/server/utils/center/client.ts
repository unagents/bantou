import { createCenterClient, type CenterClient, type SettingsStore } from "bantou-center-client";
import { getWebConfig } from "../config/web-config";

let cached: CenterClient | undefined;

/** config の file の時の設定の置き場: 何も持たず、書かない（接続先は file の center だけで決まる） */
const noStore: SettingsStore = {
  read: async () => undefined,
  write: async () => {
    throw new Error("config の file で起動した時は設定を書かない");
  },
};

/** center とつなぐ部品一式。process で 1 回だけ組んで使い回す（全ブラウザで 1 本の MCP session / events） */
export function getCenterClient(): CenterClient {
  if (cached) return cached;
  const logger = {
    info: (m: string) => console.info(`[center] ${m}`),
    warn: (m: string) => console.warn(`[center] ${m}`),
  };
  // config の file が在ればそれだけを使う（env の CENTER_URL・CENTER_TOKEN・WEB_SETTINGS_FILE は読まない）
  const file = getWebConfig();
  cached = file
    ? createCenterClient({ logger, settingsStore: noStore, env: { CENTER_URL: file.center.url, CENTER_TOKEN: file.center.token } })
    : createCenterClient({ logger });
  return cached;
}
