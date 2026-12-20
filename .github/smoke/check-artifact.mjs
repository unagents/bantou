// 成果物（file か dir）に、秘密と非公開の SDK が入っていない事を調べる: node .github/smoke/check-artifact.mjs <path>...
// 出すのは見つけた場所と種類だけ。当たった値は出さない。見つかれば 1 で終わる。良い例・悪い例の確かめは smoke.test.mjs。
// SDK の名前だけ（定数・説明の文）は、SDK の無い成果物にも正しく残るので通す。中身を読み込む形（import / require・module の path）を捕まえる。
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

const NAMES = [
  [/(^|\/)\.env(\.[^/]*)?$/, "env の file"],
  [/(^|\/)\.npmrc$/, "npm の設定"],
  [/(^|\/)(credentials|\.credentials|auth)\.json$/, "認証の file"],
  [/(^|\/)id_(rsa|ed25519|ecdsa)$/, "ssh の鍵"],
  [/\.(pem|key|p12|pfx|keychain|keychain-db|mobileprovision)$/, "鍵・証明書の file"],
  [/(^|\/)jai-(addon|sdk)[^/]*\.node$/, "非公開の SDK の addon"],
  // SDK の無い build は、空にできない jai-sdk/ に印の file（jai-sdk.absent）だけを置く
  [/(^|\/)(node_modules\/@jai-tools|\.?jai-sdk)\/(?!jai-sdk\.absent$)./, "非公開の SDK の dir の中身"],
];
const CONTENTS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\\nr\s]+[A-Za-z0-9+/=\\nr\s]{64,}/, "秘密鍵の中身"],
  [/\bgh[pousr]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}/, "GitHub の token"],
  [/\bnpm_[A-Za-z0-9]{36}\b/, "npm の token"],
  [/\bsk-ant-[A-Za-z0-9_-]{40,}|\bsk-(proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/, "AI の API の鍵"],
  [/\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/, "Google の API の鍵"],
  [/\bxox[abeoprs]-[0-9A-Za-z]{8,}-[0-9A-Za-z-]{12,}/, "Slack の token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS の鍵の id"],
  [/\bAWS_SECRET_ACCESS_KEY["']?\s*[=:]\s*["']?[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/i, "AWS の秘密の鍵"],
  [/\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/i, "Bearer の JWT"],
  [/node_modules\/@jai-tools\/agent-sdk\/|@jai-tools\/agent-sdk\/dist\//, "非公開の SDK の module"],
  [/(from|import|require\w*(\.resolve)?)\s*\(?\s*["'`]@jai-tools\/agent-sdk(\/[^"'`]*)?["'`]/, "非公開の SDK の import"],
];

const found = [];
let files = 0;
function visit(path, shown) {
  const st = lstatSync(path);
  for (const [re, why] of NAMES) if (re.test(shown)) found.push(`${shown}（名前: ${why}）`);
  // symlink の先は成果物の外かもしれず、中身を確かめられない。今の成果物に symlink は 1 つも無いので、在れば落とす
  if (st.isSymbolicLink()) found.push(`${shown}（symlink）`);
  else if (st.isDirectory()) for (const n of readdirSync(path)) visit(join(path, n), `${shown}/${n}`);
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
