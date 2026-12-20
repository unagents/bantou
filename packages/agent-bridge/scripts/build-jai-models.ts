/**
 * 非公開の SDK の `model-catalog.json` を検証して `src/plugins/jai/models.json` を作る。
 * 使い方: node --import tsx scripts/build-jai-models.ts <sdk の dir>
 * SDK の指定・dir が無い時は何も作らず 0 で終わる（catalog = null で build が通る）。dir が在って file が無い・壊れていれば 1 で終わる。
 * `src/plugins/jai/models.json` は .gitignore 済み（値を公開 repo に commit しない）。
 */
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateCatalog } from "../src/runtime/manifest.ts";

export const JAI_GITIGNORE_LINE = "packages/agent-bridge/src/plugins/jai/models.json";

/**
 * skip は「SDK の指定が無い・dir が無い」時だけ（前の出力も消す）。dir が在るのに `model-catalog.json` が無い・壊れている時は失敗する。
 * 検証してから一時 file に書いて rename する。失敗した時は前に作った出力を残さない。
 */
export function buildJaiModels(sdkDir: string | undefined, outFile: string): "built" | "skipped" {
  const tmp = `${outFile}.tmp-${process.pid}`;
  try {
    if (!sdkDir || !existsSync(sdkDir) || !statSync(sdkDir).isDirectory()) {
      rmSync(outFile, { force: true });
      return "skipped";
    }
    const src = join(sdkDir, "model-catalog.json");
    if (!existsSync(src)) throw new Error("SDK dir exists but model-catalog.json is missing");
    const catalog = validateCatalog(JSON.parse(readFileSync(src, "utf8")));
    writeFileSync(tmp, JSON.stringify(catalog, null, 2) + "\n");
    renameSync(tmp, outFile);
    return "built";
  } catch (e) {
    rmSync(tmp, { force: true });
    rmSync(outFile, { force: true });
    throw e;
  }
}

if (import.meta.main ?? process.argv[1]?.endsWith("build-jai-models.ts")) {
  try {
    const r = buildJaiModels(process.argv[2], join(import.meta.dirname, "..", "src", "plugins", "jai", "models.json"));
    console.log(`jai models: ${r}`);
  } catch (e) {
    console.error(`jai models: failed: ${(e as Error).message}`);
    process.exit(1);
  }
}
