// 名前つきの agent（置き場・共通物・版・login）の、JAI の分の記述。本体は registry の記述表を通して使う。
import { homedir } from "node:os";
import { join } from "node:path";
import { JAI_SDK_PACKAGE, jaiAddonVersion } from "./sdk.js";
import type { AgentDescriptor } from "../descriptor.js";

/**
 * 認証と設定は jai-tui の保存情報。SDK（@jai-tools/agent-sdk）も同じ物を読む（jai-io の config.rs の paths）。
 * 設定の置き場は XDG_CONFIG_HOME（空でない時）、無ければ HOME/.config の下の jai-tui。
 * 鍵の file（secret.key）と会話の保存先（sessions）は data 側（XDG_DATA_HOME、無ければ HOME/.local/share の下の jai-tui）に在り、ここが返す dir には無い。
 * 置き場だけを渡す専用の env は無い（envName = null）。SDK は JAI_API_KEY と JAI_USER_ID の両方が在れば、保存情報より先にそれを使う。
 */
export const jaiDefaultDir = (env: NodeJS.ProcessEnv): string => join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "jai-tui");

export const JAI_HOME: AgentDescriptor["home"] = { envName: null, defaultDir: jaiDefaultDir };

/** 置き場を分けられないので、共通物の link は張らない。 */
export const JAI_SHARED: AgentDescriptor["shared"] = { entries: [], former: [] };

/** 実行 file も `--version` も無い。版は SDK の package の版（read。path = addon の場所）。最小の版は決めない（SDK の中で確かめる）。 */
export const JAI_VERSION: AgentDescriptor["version"] = { marker: JAI_SDK_PACKAGE, parse: () => null, min: null, read: (path) => jaiAddonVersion(path) };
