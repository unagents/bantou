// manifest.json を Tauri updater と同じ形式（minisign 形式を base64 で包んだもの）で署名し、manifest.json.sig を作る。
// 署名の本体は scripts/release/sign-updater.py（uv で実行。Mac の更新用 tar.gz と共通）。
// build（build-linux.ts）とは別の、配布前の独立した工程。鍵は作らない。
// 使い方: node scripts/sign-manifest.mjs <出力dir> --pubkey <公開鍵file>
//   秘密鍵   : TAURI_SIGNING_PRIVATE_KEY_PATH または TAURI_SIGNING_PRIVATE_KEY（sign-updater.py が直接読む）
//   password : TAURI_SIGNING_PRIVATE_KEY_PASSWORD
//   uv       : PATH に在る uv
// 鍵と password の値は出力しない。署名の前に manifest を共通の契約（parseUpdateManifest）で確かめ、
// 署名の後に verify-updater.mjs で公開鍵による検証をする（--pubkey は必須）。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUpdateManifest } from "../src/update-manifest.ts";

// src/update-manifest.ts の MANIFEST_NAME / MANIFEST_SIGNATURE_NAME と同じ値（test で照合する）
export const MANIFEST_NAME = "manifest.json";
export const MANIFEST_SIGNATURE_NAME = "manifest.json.sig";
const SIGNER = fileURLToPath(new URL("../../../scripts/release/sign-updater.py", import.meta.url));

function fail(message) {
  console.error(`sign-manifest: ${message}`);
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  let outdir;
  let pubkey;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pubkey") pubkey = args[++i];
    else if (!outdir) outdir = args[i];
    else fail(`余分な引数: ${args[i]}`);
  }
  if (!outdir) fail("使い方: node scripts/sign-manifest.mjs <出力dir> --pubkey <公開鍵file>");
  if (args.includes("--pubkey") && !pubkey) fail("--pubkey に公開鍵 file を指定する");
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY_PATH && !process.env.TAURI_SIGNING_PRIVATE_KEY) {
    fail("TAURI_SIGNING_PRIVATE_KEY_PATH か TAURI_SIGNING_PRIVATE_KEY が要る（鍵は作らない）");
  }
  if (!pubkey) fail("--pubkey <公開鍵file> が要る（公開鍵で検証していない署名は作らない）");

  const manifest = resolve(outdir, MANIFEST_NAME);
  const signature = resolve(outdir, MANIFEST_SIGNATURE_NAME);
  if (!existsSync(manifest)) fail(`${manifest} が無い。先に build する`);

  // 署名の前に、共通の契約で manifest を確かめる（契約を満たさないものには署名しない）
  const text = readFileSync(manifest, "utf8");
  let parsed;
  try {
    parsed = parseUpdateManifest(text);
  } catch (e) {
    fail(`${manifest} が更新の契約を満たさない: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!parsed) fail(`${manifest} が更新の契約を満たさない`);
  // commit していない変更のある tree から作った manifest には署名しない
  if (JSON.parse(text).dirty === true) fail(`${manifest} の dirty が true。commit 済みの tree から build し直す`);

  // 古い署名を成功と取り違えないよう、先に消す
  rmSync(signature, { force: true });

  try {
    // stderr は理由を見せるために通す（sign-updater.py は鍵・password の値を出さない）
    execFileSync("uv", ["run", "--quiet", "--locked", "--script", SIGNER, manifest, "--pubkey", resolve(pubkey)], { stdio: ["ignore", "ignore", "inherit"] });
  } catch (e) {
    fail(`sign-updater.py が失敗した（status ${e.status ?? "なし"}${e.code ? `、${e.code}` : ""}）`);
  }
  if (!existsSync(signature)) fail(`${signature} が作られなかった`);

  const verify = join(dirname(fileURLToPath(import.meta.url)), "verify-updater.mjs");
  try {
    execFileSync(process.execPath, [verify, resolve(pubkey), manifest, signature], { stdio: "ignore" });
  } catch {
    rmSync(signature, { force: true });
    fail("署名を公開鍵で検証できなかった（署名は消した）");
  }
  console.log(`署名: ${signature}（公開鍵で検証済み）`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
