/** 本体は packages/agent-bridge/scripts/jai/check.ts。流し方: packages/center で `node --import tsx scripts/jai-sdk-check.ts`。 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runJaiSdkCheck } from "../../agent-bridge/scripts/jai/index.ts";
import { findJaiAddon, jaiSdkDir, loadJaiSdk } from "../src/agents/jai/sdk.js";

process.exit(
  await runJaiSdkCheck({
    sdkDir: () => jaiSdkDir(),
    loadSdk: () => loadJaiSdk(),
    findAddon: () => findJaiAddon(undefined),
    ownTypesFile: join(fileURLToPath(import.meta.url), "..", "..", "..", "agent-bridge", "src", "plugins", "jai", "sdk-types.ts"),
  }),
);
