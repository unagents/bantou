// 名前つきの agent（置き場・共通物・版・login）の、JAI の分の記述。本体は registry の記述表を通して使う。
import { JAI_SDK_PACKAGE, jaiAddonVersion, jaiDefaultDir } from "@agent-hand/bantou-agent-bridge/plugins/jai";
import type { AgentDescriptor } from "../descriptor.js";

export const JAI_HOME: AgentDescriptor["home"] = { envName: null, defaultDir: jaiDefaultDir };

/** 置き場を分けられないので、共通物の link は張らない。 */
export const JAI_SHARED: AgentDescriptor["shared"] = { entries: [], former: [] };

/** 実行 file も `--version` も無い。版は SDK の package の版（read。path = addon の場所）。最小の版は決めない（SDK の中で確かめる）。 */
export const JAI_VERSION: AgentDescriptor["version"] = { marker: JAI_SDK_PACKAGE, parse: () => null, min: null, read: (path) => jaiAddonVersion(path) };

export { jaiDefaultDir };
