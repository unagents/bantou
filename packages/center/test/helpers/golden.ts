import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** golden（期待の値を置いた読める形の file）の置き場。 */
export const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "golden");

/** 作り直しは、この env が "1" の時だけ。普通に流した時は比べるだけ。 */
export const GOLDEN_UPDATE_ENV = "BANTOU_UPDATE_GOLDEN";

/** actual を golden/<rel> と比べる。env BANTOU_UPDATE_GOLDEN=1 の時だけ書き直す（無い file も、その時だけ作る）。 */
export function expectGolden(rel: string, actual: string): void {
  const path = join(GOLDEN_DIR, rel);
  const text = actual.endsWith("\n") ? actual : `${actual}\n`;
  if (process.env[GOLDEN_UPDATE_ENV] === "1") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return;
  }
  assert.ok(existsSync(path), `golden が無い: ${rel}（作るには ${GOLDEN_UPDATE_ENV}=1 で流す）`);
  assert.equal(text, readFileSync(path, "utf8"), `golden と違う: ${rel}（意図した変更なら ${GOLDEN_UPDATE_ENV}=1 で作り直して差分を確かめる）`);
}
