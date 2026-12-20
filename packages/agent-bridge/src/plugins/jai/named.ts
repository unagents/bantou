import { homedir } from "node:os";
import { join } from "node:path";

/**
 * 認証と設定は jai-tui の保存情報。SDK（@jai-tools/agent-sdk）も同じ物を読む（jai-io の config.rs の paths）。
 * 設定の置き場は XDG_CONFIG_HOME（空でない時）、無ければ HOME/.config の下の jai-tui。
 * 鍵の file（secret.key）と会話の保存先（sessions）は data 側に在り、ここが返す dir には無い。
 * 置き場だけを渡す専用の env は無い。SDK は JAI_API_KEY と JAI_USER_ID の両方が在れば、保存情報より先にそれを使う。
 */
export const jaiDefaultDir = (env: NodeJS.ProcessEnv): string => join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "jai-tui");
