import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { builtinPlugins } from "../../src/plugins/index.ts";

it("plugin places exist and registry list is empty for now", () => {
  for (const d of ["claude", "codex", "jai"]) assert.ok(existsSync(join(import.meta.dirname, "..", "..", "src", "plugins", d)));
  assert.deepEqual(builtinPlugins, []);
});
