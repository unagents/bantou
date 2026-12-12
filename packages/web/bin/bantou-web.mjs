#!/usr/bin/env node
// bantou-web: build 済みの Nitro（.output/server/index.mjs）を、config の file（--config <path>）で起こす。
// config の path だけを env BANTOU_WEB_CONFIG に入れる（中身の token 等は env に載せず、message にも出さない）。
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkWebConfig } from "./web-config-check.mjs";

const binDir = dirname(fileURLToPath(import.meta.url));
const USAGE = "usage: bantou-web --config <path> | bantou-web --version | bantou-web --help";

function fail(message, code = 2) {
  console.error(`bantou-web: ${message}`);
  process.exit(code);
}

/** 引数を解釈する。不正なら { error } を返す。 */
export function parseArgs(argv) {
  let config;
  let help = false;
  let version = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) return { error: "--config に path が要る" };
      config = argv[++i];
    } else if (a.startsWith("--config=")) {
      config = a.slice("--config=".length);
      if (config === "") return { error: "--config に path が要る" };
    } else if (a === "--help" || a === "-h") {
      help = true;
    } else if (a === "--version" || a === "-v") {
      version = true;
    } else {
      return { error: `知らない引数: ${a}` };
    }
  }
  return { config, help, version };
}

const args = parseArgs(process.argv.slice(2));
if (args.error) {
  console.error(USAGE);
  fail(args.error);
}
if (args.help) {
  console.log(USAGE);
  console.log("  --config <path>  config の file（JSON: center・listen・guard）。必須");
  console.log("  --version        この package の版を出す");
  process.exit(0);
}
if (args.version) {
  console.log(JSON.parse(readFileSync(join(binDir, "..", "package.json"), "utf8")).version);
  process.exit(0);
}
if (args.config === undefined) {
  console.error(USAGE);
  fail("--config <path> が要る");
}

const configPath = resolve(args.config);
try {
  if (!statSync(configPath).isFile()) fail(`config の file が file でない: ${configPath}`, 1);
  accessSync(configPath, constants.R_OK);
} catch (e) {
  fail(`config の file を読めない（${e?.code ?? "unknown"}）: ${configPath}`, 1);
}

// server を起こす前に中身を検査する（server と同じ検査）。誤りなら項目ごとの文を出して止める（待ち受けない）。
let json;
try {
  json = JSON.parse(readFileSync(configPath, "utf8"));
} catch {
  fail(`config の file が JSON として読めない: ${configPath}`, 1);
}
const checked = checkWebConfig(json);
if (checked.errors.length > 0) {
  for (const m of checked.errors) console.error(`bantou-web: ${m}`);
  fail(`config の file が誤っているので起動しない: ${configPath}`, 1);
}

const entry = join(binDir, "..", ".output", "server", "index.mjs");
try {
  accessSync(entry, constants.R_OK);
} catch {
  fail(`build 済みの server が無い: ${entry}（repo から使う時は先に nuxt build）`, 1);
}

process.env.BANTOU_WEB_CONFIG = configPath;
await import(entry);
