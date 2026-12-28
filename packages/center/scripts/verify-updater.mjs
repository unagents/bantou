// Tauri updater 署名（minisign 形式を base64 で包んだもの）を、公開鍵だけで検証する。
// 使い方: node verify-updater.mjs <pubkey-file> <artifact> <artifact.sig>
// 検証の本体は ../src/update-signature.ts（Center と共有）。ここは file を読んで呼ぶだけ。
import fs from 'node:fs';
import { inspectUpdaterSignature } from '../src/update-signature.ts';
const [pubPath, filePath, sigPath] = process.argv.slice(2);
const r = inspectUpdaterSignature(fs.readFileSync(pubPath, 'utf8'), fs.readFileSync(filePath), fs.readFileSync(sigPath, 'utf8'));
console.log(JSON.stringify(r));
process.exit(r.keyid_match && r.file_signature_ok && r.trusted_comment_ok ? 0 : 1);
