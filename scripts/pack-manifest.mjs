// npm に出す package.json から、利用者に要らない物（devDependencies・scripts）を落とす。
//   node ../../scripts/pack-manifest.mjs prepare   … prepack の最後（build の後）。元の package.json を退避して、公開用の形に書き換える
//   node ../../scripts/pack-manifest.mjs restore   … postpack。退避した物に戻す（退避が無ければ何もしない）
// 元に戻す前提: prepare は build が済んでから呼ぶ（build が落ちても package.json は替わらない）。
// pack・publish が書き換えの後で落ち、postpack が走らなかった時は、残った退避から、次の prepare・restore が先に戻す。
// 退避は node_modules/.cache の中（git の対象外）。実行 dir（cwd）の package.json を対象にする。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.cwd();
const manifest = join(dir, "package.json");
const backup = join(dir, "node_modules", ".cache", "pack-manifest", "package.json.orig");
const DROP = ["devDependencies", "scripts"];

function restore() {
  if (!existsSync(backup)) return false;
  renameSync(backup, manifest);
  return true;
}

function prepare() {
  restore(); // 前の pack が途中で落ちた残りがあれば、先に戻す
  const text = readFileSync(manifest, "utf8");
  const pkg = JSON.parse(text);
  for (const k of DROP) delete pkg[k];
  mkdirSync(join(backup, ".."), { recursive: true });
  writeFileSync(backup, text);
  try {
    writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
  } catch (e) {
    restore();
    throw e;
  }
}

const mode = process.argv[2];
if (mode === "prepare") prepare();
else if (mode === "restore") {
  restore();
  rmSync(join(backup, ".."), { recursive: true, force: true });
} else {
  console.error("usage: pack-manifest.mjs prepare|restore");
  process.exit(2);
}
