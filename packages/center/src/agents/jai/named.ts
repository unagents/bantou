// 名前つきの agent（置き場・共通物・版・login）の、JAI の分の記述。本体は registry の記述表を通して使う。
import { homedir } from "node:os";
import { join } from "node:path";
import { JAI_EXECUTABLE, jaiHostVersion, parseJaiHello } from "./path.js";
import type { AgentDescriptor } from "../descriptor.js";

/**
 * 認証と設定は jai-tui の保存情報。橋（jai-host）も同じ物を読む（jai-io の config.rs の paths）。
 * 設定の置き場は XDG_CONFIG_HOME（空でない時）、無ければ HOME/.config の下の jai-tui。
 * 鍵の file（secret.key）と会話の保存先（sessions）は data 側（XDG_DATA_HOME、無ければ HOME/.local/share の下の jai-tui）に在り、ここが返す dir には無い。
 * 置き場だけを渡す専用の env は無い（envName = null）。橋は JAI_API_KEY と JAI_USER_ID の両方が在れば、保存情報より先にそれを使う。
 */
export const jaiDefaultDir = (env: NodeJS.ProcessEnv): string => join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "jai-tui");

export const JAI_HOME: AgentDescriptor["home"] = { envName: null, defaultDir: jaiDefaultDir };

/** 置き場を分けられないので、共通物の link は張らない。 */
export const JAI_SHARED: AgentDescriptor["shared"] = { entries: [], former: [] };

/** 橋は `--version` を持たないので、版は hello の往復（read）で読む。最小の版は決めない。parse は hello の返事の stdout を読む。 */
export const JAI_VERSION: AgentDescriptor["version"] = { marker: JAI_EXECUTABLE, parse: (out) => parseJaiHello(out)?.hostVersion || null, min: null, read: (path) => jaiHostVersion(path) };
