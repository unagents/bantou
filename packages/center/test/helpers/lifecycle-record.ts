// 使い方: bun test/helpers/lifecycle-record.ts <src の root> <old|new> <出力 file>
// 0.1.81 を展開した tree の src に流して fixtures/lifecycle-parity.json を作る（今の src に流して比べる時は <出力 file> を別にして diff）。
import { writeFileSync } from "node:fs";
import { loadMods } from "./lifecycle-mods.js";
import { lifecycleScenarios } from "./lifecycle-scenarios.js";

const [root, kind, out] = process.argv.slice(2) as [string, "old" | "new", string];
const mods = await loadMods(root, kind);
const res: Record<string, unknown> = {};
for (const [name, fn] of Object.entries(lifecycleScenarios)) {
  try {
    res[name] = await fn(mods);
  } catch (e) {
    res[name] = { error: e instanceof Error ? e.message : String(e) };
  }
}
writeFileSync(out, `${JSON.stringify(res, null, 1)}\n`);
process.exit(0);
