// 成果物（file か dir）に、秘密と非公開の SDK が入っていない事を調べる: node .github/smoke/check-artifact.mjs <path>...
// 出すのは見つけた場所と種類だけ。当たった値は出さない。見つかれば 1 で終わる。
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

const NAMES = [
  [/(^|\/)\.env(\.[^/]*)?$/, "env の file"],
  [/(^|\/)\.npmrc$/, "npm の設定"],
  [/(^|\/)(credentials|\.credentials|auth)\.json$/, "認証の file"],
  [/(^|\/)id_(rsa|ed25519|ecdsa)$/, "ssh の鍵"],
  [/\.(pem|key|p12|pfx|keychain|keychain-db|mobileprovision)$/, "鍵・証明書の file"],
  [/(^|\/)jai-addon[^/]*\.node$/, "非公開の SDK の addon"],
  // SDK の無い build は、空にできない jai-sdk/ に印の file（jai-sdk.absent）だけを置く
  [/(^|\/)(node_modules\/@jai-tools|\.?jai-sdk)\/(?!jai-sdk\.absent$)./, "非公開の SDK の dir の中身"],
];
const CONTENTS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\\nr\s]+[A-Za-z0-9+/=\\nr\s]{64,}/, "秘密鍵の中身"],
  [/\bgh[pousr]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}/, "GitHub の token"],
  [/\bnpm_[A-Za-z0-9]{36}\b/, "npm の token"],
  [/\bsk-ant-[A-Za-z0-9_-]{40,}/, "AI の API の鍵"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS の鍵"],
  [/node_modules\/@jai-tools\/agent-sdk\/|@jai-tools\/agent-sdk\/dist\//, "非公開の SDK の module"],
];

const found = [];
let files = 0;
function visit(path, shown) {
  const st = lstatSync(path);
  for (const [re, why] of NAMES) if (re.test(shown)) found.push(`${shown}（名前: ${why}）`);
  if (st.isDirectory()) for (const n of readdirSync(path)) visit(join(path, n), `${shown}/${n}`);
  else if (st.isFile()) {
    files++;
    const text = readFileSync(path, "latin1");
    for (const [re, why] of CONTENTS) if (re.test(text)) found.push(`${shown}（中身: ${why}）`);
  }
}

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error("usage: node .github/smoke/check-artifact.mjs <path>...");
  process.exit(2);
}
for (const p of paths) visit(p, basename(p));
for (const f of found) console.error(`NG  ${f}`);
if (files === 0) console.error("NG  調べる file が無い");
if (found.length > 0 || files === 0) process.exit(1);
console.log(`ok  秘密と非公開の SDK は無い（${files} file）`);
