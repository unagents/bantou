// Tauri updater 署名（minisign 形式を base64 で包んだもの）を、公開鍵だけで検証する。
// 使い方: node verify-updater.mjs <pubkey-file> <artifact> <artifact.sig>
import fs from 'node:fs';
import crypto from 'node:crypto';
const [pubPath, filePath, sigPath] = process.argv.slice(2);
const unwrap = (p) => Buffer.from(fs.readFileSync(p, 'utf8').trim(), 'base64').toString('utf8').split('\n');
const pubLines = unwrap(pubPath);
const pkRaw = Buffer.from(pubLines[1], 'base64');
const sigLines = unwrap(sigPath);
const sRaw = Buffer.from(sigLines[1], 'base64');
const trusted = sigLines[2].replace(/^trusted comment: /, '');
const globalSig = Buffer.from(sigLines[3], 'base64');
const alg = sRaw.subarray(0, 2).toString();
const sig = sRaw.subarray(10, 74);
const key = crypto.createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pkRaw.subarray(10, 42)]),
  format: 'der', type: 'spki',
});
const data = fs.readFileSync(filePath);
const msg = alg === 'ED' ? crypto.createHash('blake2b512').update(data).digest() : data;
const r = {
  pubkey_alg: pkRaw.subarray(0, 2).toString(), sig_alg: alg,
  keyid_match: pkRaw.subarray(2, 10).equals(sRaw.subarray(2, 10)),
  file_signature_ok: crypto.verify(null, msg, key, sig),
  trusted_comment_ok: crypto.verify(null, Buffer.concat([sig, Buffer.from(trusted)]), key, globalSig),
  trusted_comment: trusted,
};
console.log(JSON.stringify(r));
process.exit(r.keyid_match && r.file_signature_ok && r.trusted_comment_ok ? 0 : 1);
