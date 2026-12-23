// npm package に同梱した JAI の実行子の entry（bin/jai-session.mjs。scripts/build-jai-session.mjs が作る）の場所を、常駐本体へ渡す。
// 内部用の env BANTOU_JAI_SESSION_ENTRY: 外から渡された値は使わない。自分の package の物が在ればその絶対 path で上書きし、無ければ消す（worker の起動先を外から指させない）。
// SDK は entry に入っていない（実行子が実行の時に host の置き場から読む）。
import { existsSync } from "node:fs";
import { join } from "node:path";

export const JAI_SESSION_ENTRY_ENV = "BANTOU_JAI_SESSION_ENTRY";
export const JAI_SESSION_ENTRY_FILE = "jai-session.mjs";

/** binDir（bin/bantou.mjs の在る dir の絶対 path）から entry を決めて env に入れる。返すのは入れた絶対 path、無ければ null。 */
export function applyJaiSessionEntry(binDir, env = process.env) {
  const entry = join(binDir, JAI_SESSION_ENTRY_FILE);
  if (existsSync(entry)) {
    env[JAI_SESSION_ENTRY_ENV] = entry;
    return entry;
  }
  delete env[JAI_SESSION_ENTRY_ENV];
  return null;
}
