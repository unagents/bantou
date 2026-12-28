// manifest.json を既存の Tauri signer（minisign 形式を base64 で包んだもの）で署名し、manifest.json.sig を作る。
// build（build-linux.ts）とは別の、配布前の独立した工程。鍵は作らない。
// 使い方: node scripts/sign-manifest.mjs <出力dir> [--pubkey <公開鍵file>]
//   秘密鍵   : TAURI_SIGNING_PRIVATE_KEY_PATH または TAURI_SIGNING_PRIVATE_KEY（tauri が直接読む）
//   password : TAURI_SIGNING_PRIVATE_KEY_PASSWORD
//   tauri CLI: TAURI_BIN（既定 "tauri"）
// 鍵と password の値は出力しない。--pubkey を渡すと、署名後に verify-updater.mjs で検証する。
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// src/update-manifest.ts の MANIFEST_NAME / MANIFEST_SIGNATURE_NAME と同じ値（test で照合する）
export const MANIFEST_NAME = "manifest.json";
export const MANIFEST_SIGNATURE_NAME = "manifest.json.sig";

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
  if (!outdir) fail("使い方: node scripts/sign-manifest.mjs <出力dir> [--pubkey <公開鍵file>]");
  if (args.includes("--pubkey") && !pubkey) fail("--pubkey に公開鍵 file を指定する");
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY_PATH && !process.env.TAURI_SIGNING_PRIVATE_KEY) {
    fail("TAURI_SIGNING_PRIVATE_KEY_PATH か TAURI_SIGNING_PRIVATE_KEY が要る（鍵は作らない）");
  }

  const manifest = resolve(outdir, MANIFEST_NAME);
  const signature = resolve(outdir, MANIFEST_SIGNATURE_NAME);
  if (!existsSync(manifest)) fail(`${manifest} が無い。先に build する`);
  // 古い署名を成功と取り違えないよう、先に消す
  rmSync(signature, { force: true });

  try {
    // 出力は表示しない（鍵・password を画面に残さない）
    execFileSync(process.env.TAURI_BIN ?? "tauri", ["signer", "sign", manifest], { stdio: "ignore" });
  } catch (e) {
    fail(`tauri signer sign が失敗した（status ${e.status ?? "なし"}${e.code ? `、${e.code}` : ""}）`);
  }
  if (!existsSync(signature)) fail(`${signature} が作られなかった`);

  if (pubkey) {
    const verify = join(dirname(fileURLToPath(import.meta.url)), "verify-updater.mjs");
    try {
      execFileSync(process.execPath, [verify, resolve(pubkey), manifest, signature], { stdio: "ignore" });
    } catch {
      rmSync(signature, { force: true });
      fail("署名を公開鍵で検証できなかった（署名は消した）");
    }
  }
  console.log(`署名: ${signature}${pubkey ? "（公開鍵で検証済み）" : "（検証は未実施）"}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
