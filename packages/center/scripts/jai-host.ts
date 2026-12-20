/** bridge の JAI build の部品へ渡す、center 側の事実（SDK の置き場・addon の名前・版の file 名・入口を置き換える先）。 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JaiBuildHost } from "../../agent-bridge/scripts/jai/stage.ts";
import { JAI_SDK_VERSION_FILE, jaiAddonName, jaiSdkDir } from "../src/agents/jai/sdk.js";

export const jaiBuildHost: JaiBuildHost = {
  sdkDir: () => jaiSdkDir(),
  addonName: jaiAddonName,
  versionFile: JAI_SDK_VERSION_FILE,
  entryFrom: join(dirname(fileURLToPath(import.meta.url)), "..", "src", "agents", "jai"),
};
