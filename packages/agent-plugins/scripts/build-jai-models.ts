/**
 * 非公開の SDK の `model-catalog.json` を検証して `src/jai/models.json` を作る。
 * 使い方: node --import tsx scripts/build-jai-models.ts <sdk の dir>
 * SDK の dir が無い・file が無い時は何も作らず 0 で終わる（catalog = null で build が通る）。壊れていれば 1 で終わる。
 * `src/jai/models.json` は .gitignore 済み（値を公開 repo に commit しない）。
 */
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { validateCatalog } from "@agent-hand/bantou-agent-runtime/manifest";

export const JAI_GITIGNORE_LINE = "packages/agent-plugins/src/jai/models.json";

export function buildJaiModels(sdkDir: string | undefined, outFile: string): "built" | "skipped" {
  const src = sdkDir ? join(sdkDir, "model-catalog.json") : "";
  if (!src || !existsSync(src)) {
    rmSync(outFile, { force: true });
    return "skipped";
  }
  const catalog = validateCatalog(JSON.parse(readFileSync(src, "utf8")));
  writeFileSync(outFile, JSON.stringify(catalog, null, 2) + "\n");
  return "built";
}

if (import.meta.main ?? process.argv[1]?.endsWith("build-jai-models.ts")) {
  try {
    const r = buildJaiModels(process.argv[2], join(import.meta.dirname, "..", "src", "jai", "models.json"));
    console.log(`jai models: ${r}`);
  } catch (e) {
    console.error(`jai models: invalid catalog: ${(e as Error).message}`);
    process.exit(1);
  }
}
