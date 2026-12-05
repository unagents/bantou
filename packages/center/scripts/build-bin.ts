/**
 * 単体バイナリを作る: Nitro（nuxt build の .output）を先に作り、入口 src/cli.ts を `bun build --compile` で固める。
 * 入口は daemon の時だけ `../.output/server/index.mjs` を import する（文字列の path なので bun が .output と、その node_modules
 * （Nitro が追跡して写した物）まで 1 つの file に入れる）。
 * 使い方: bun scripts/build-bin.ts [--target <bun-target>] [--outfile <path>]（npm run build:bin は gen-instructions と nuxt build を先に行う）
 * 例: npm run build:bin -- --target=bun-darwin-arm64 --outfile dist-bin/bantou-center-darwin-arm64
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUN_COMPILE_ENV, bunCompileArgs } from "./bun-compile.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let target: string | undefined;
let outfile = join(root, "dist-bin", "bantou-center");

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const m = /^(--target|--outfile)(?:=(.*))?$/.exec(argv[i]);
  const value = m ? (m[2] ?? argv[++i]) : undefined;
  if (!m || !value) {
    console.error("usage: build-bin.ts [--target <bun-target>] [--outfile <path>]");
    process.exit(2);
  }
  if (m[1] === "--target") target = value;
  else outfile = value;
}

if (!existsSync(join(root, ".output", "server", "index.mjs"))) {
  console.error("Nitro の出力（.output）が無い。先に nuxt build を行う（npm run build:bin は行う）");
  process.exit(1);
}

const args = bunCompileArgs({ entry: join(root, "src", "cli.ts"), outfile, ...(target ? { target } : {}) });
console.error(`bun ${args.join(" ")}`);
const r = spawnSync("bun", args, { cwd: root, stdio: "inherit", env: { ...process.env, ...BUN_COMPILE_ENV } });
process.exit(r.status ?? 1);
