// 検査の script の確かめ（build しない。手元で流せる）: node --test .github/smoke/smoke.test.mjs
// 秘密の形は全部合成。file に形のまま書くと秘密の検査に当たるので、その場でつなげて作る。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkTarget } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "smoke-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

let seq = 0;
/** files（path → 中身）だけの成果物を作って検査する。 */
function check(files, prepare = () => {}) {
  const dir = join(root, `artifact-${++seq}`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  prepare(dir);
  const r = spawnSync(process.execPath, [join(here, "check-artifact.mjs"), dir], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}
const x = (n, c = "a1B2") => c.repeat(n).slice(0, n);
const SDK = ["@jai-tools", "agent-sdk"].join("/");
const jwt = ["eyJ" + x(20), x(30), x(40)].join(".");

/** 種類 → [file 名, 中身, 値（出力に出てはいけない物）]。 */
const BAD = {
  "SDK の import（静的）": ["a.js", `import { query } from "${SDK}";`],
  "SDK の import（minify）": ["a.js", `import{query as q}from"${SDK}";`],
  "SDK の import（副作用だけ）": ["a.js", `import '${SDK}';`],
  "SDK の import（動的）": ["a.js", `const s = await import("${SDK}");`],
  "SDK の require": ["a.js", `var s = require("${SDK}");`],
  "SDK の require（bundler の名前）": ["a.js", `var s = __require2('${SDK}/sub');`],
  "SDK の require.resolve": ["a.js", `require.resolve("${SDK}")`],
  "SDK の module の path": ["a.js", `// node_modules/${SDK}/dist/index.js`],
  "SDK の addon（jai-addon）": ["native/jai-addon.darwin-arm64.node", "x"],
  "SDK の addon（jai-sdk）": ["native/jai-sdk.linux-x64-gnu.node", "x"],
  "SDK の addon（jai-sdk だけ）": ["jai-sdk.node", "x"],
  "SDK の dir の中身": ["jai-sdk/jai-addon.version", "1"],
  "Slack の bot の token": ["a.js", ["xoxb", x(12, "1234567890"), x(12, "1234567890"), x(24)].join("-"), x(24)],
  "Slack の user の token": ["a.js", ["xoxp", x(12, "1234567890"), x(12, "1234567890"), x(12, "1234567890"), x(32)].join("-"), x(32)],
  "Google の API の鍵": ["a.js", `key: "${"AI" + "za"}${x(35)}"`, x(35)],
  "AI の鍵（sk-proj）": ["a.js", ["sk", "proj", x(48)].join("-"), x(48)],
  "AI の鍵（sk-ant）": ["a.js", ["sk", "ant", "api03", x(80)].join("-"), x(80)],
  "Bearer の JWT": ["a.js", `{"authorization":"Bearer ${jwt}"}`, jwt],
  "AWS の秘密の鍵（env）": ["a.sh", `${"AWS_SECRET"}_ACCESS_KEY=${x(40)}\n`, x(40)],
  "AWS の秘密の鍵（JSON）": ["a.js", `{"${"AWS_SECRET"}_ACCESS_KEY": "${x(40)}"}`, x(40)],
  "AWS の鍵の id": ["a.js", `${"AK" + "IA"}${x(16, "A1B2")}`, x(16, "A1B2")],
  "GitHub の token": ["a.js", ["gh" + "p", x(36)].join("_"), x(36)],
  "npm の token": ["a.js", ["np" + "m", x(36)].join("_"), x(36)],
  "秘密鍵": ["a.txt", `${"-----BEGIN"} PRIVATE KEY-----\n${x(100)}\n`, x(100)],
  "env の file": [".env", "A=1"],
  "npm の設定": [".npmrc", "x"],
  "証明書の file": ["a.p12", "x"],
};
for (const [kind, [file, text, secret]] of Object.entries(BAD)) {
  test(`悪い例を捕まえ、値は出さない: ${kind}`, () => {
    const r = check({ "ok.js": "export {};", [file]: text });
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(file), r.out);
    if (secret) assert.ok(!r.out.includes(secret), "値が出力に出た");
  });
}

const GOOD = {
  "SDK の名前の説明の文": ["README.md", `JAI の SDK（\`${SDK}\`）は配布物に入れない。${SDK} は各 host が用意する。`],
  "SDK の名前の定数と理由の文": ["a.js", `var JAI_SDK_PACKAGE = "${SDK}"; throw new Error(\`\${JAI_SDK_PACKAGE} が無い\`);`],
  "SDK の名前の説明（import の語の近く）": ["a.js", `// import する SDK は ${SDK}（無ければ使えない）`],
  "型・変数の名前": ["a.d.ts", "export type JaiSdkDriver = {}; export interface BearerToken { jaiAddonPath: string }"],
  "SDK の無い build の印": ["jai-sdk/jai-sdk.absent", "This build has no JAI SDK.\n"],
  "短いダミー（Slack）": ["README.md", "SLACK_TOKEN=xoxb-xxxx, xoxp-your-token-here, xoxb-"],
  "短いダミー（API の鍵）": ["README.md", "sk-proj-xxxx sk-ant-... AIza... AIzaSyXXXX"],
  "短いダミー（AWS）": ["README.md", "AWS_SECRET_ACCESS_KEY=xxxx\nAWS_SECRET_ACCESS_KEY=<your key>\nprocess.env.AWS_SECRET_ACCESS_KEY"],
  "短いダミー（Bearer）": ["a.js", "headers.authorization = `Bearer ${token}`; // Bearer eyJ... , Bearer synthetic-token"],
  "font の名前（sk- を含む）": ["space-grotesk-vietnamese-wght-normal.css", "@import 'space-grotesk-latin-ext-wght-normal.woff2';"],
  "秘密鍵のひな形": ["a.js", `const head = "${"-----BEGIN"} PRIVATE KEY-----"; const foot = "-----END PRIVATE KEY-----";`],
};
for (const [kind, [file, text]] of Object.entries(GOOD)) {
  test(`良い例は通す: ${kind}`, () => {
    const r = check({ [file]: text });
    assert.equal(r.code, 0, r.out);
  });
}

test("symlink は、先が中でも外でも落とす。先の中身は読まない", () => {
  for (const to of ["ok.js", "/etc/hosts", "missing"]) {
    const r = check({ "ok.js": "export {};" }, (dir) => symlinkSync(to, join(dir, "link")));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /link（symlink）/);
  }
});
test("空の成果物・無い成果物は落とす", () => {
  assert.equal(check({}, (dir) => mkdirSync(dir)).code, 1);
  assert.notEqual(check({}).code, 0);
});

/** run.sh を source して clean を 1 回呼ぶ。 */
const clean = (vars, ...paths) => spawnSync("bash", ["-c", `source "$1"; ${vars}; shift; clean "$@"`, "bash", join(here, "run.sh"), ...paths], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: root } });
test("run.sh の clean: 自分の出力先だけを消す", () => {
  const mine = join(root, "bantou-smoke/pack");
  mkdirSync(mine, { recursive: true });
  const r = clean(":", mine);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(mine));
});
test("run.sh の clean: 空・/・置き場の外・.. は、何も消さずに止まる", () => {
  const mine = join(root, "bantou-smoke/install");
  const other = join(root, "other/keep");
  for (const d of [mine, other]) mkdirSync(d, { recursive: true });
  for (const bad of ["", "/", root, other, join(root, "bantou-smoke"), `${root}/bantou-smoke/../other/keep`]) {
    const r = clean(":", mine, bad);
    assert.equal(r.status, 1, `'${bad}' が通った`);
    assert.ok(existsSync(mine) && existsSync(other), `'${bad}' で消えた物が在る`);
  }
  for (const vars of ["WORK=", "WORK=/", "REPO="]) {
    assert.equal(clean(vars, "/x").status, 1, vars);
    assert.equal(clean(vars, "/packages/a/b").status, 1, vars);
  }
  assert.ok(existsSync(mine) && existsSync(other));
});

// つなぐ先の守り: 台の broker でなければ、Server を起こす前に落ちる（checkTarget は boot の最初に呼ばれる）
const GOOD_TARGET = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "38123", AGENT_MESSENGER_DISCOVERY: "off" };
test("つなぐ先の守り: 台の broker なら通る", () => assert.doesNotThrow(() => checkTarget(GOOD_TARGET)));
for (const [what, patch, re] of [
  ["port の指定が無い", { AGENT_MESSENGER_PORT: undefined }, /指定が無い/],
  ["port が空", { AGENT_MESSENGER_PORT: "" }, /指定が無い/],
  ["既定の port（7901）", { AGENT_MESSENGER_PORT: "7901" }, /7901/],
  ["loopback でない", { AGENT_MESSENGER_HOST: "10.0.0.5" }, /loopback/],
  ["host の指定が無い", { AGENT_MESSENGER_HOST: undefined }, /loopback/],
  ["discovery が切れていない", { AGENT_MESSENGER_DISCOVERY: "on" }, /discovery/],
  ["discovery の指定が無い", { AGENT_MESSENGER_DISCOVERY: undefined }, /discovery/],
]) {
  test(`つなぐ先の守り: ${what}は、Server を起こさずに落ちる`, () => assert.throws(() => checkTarget({ ...GOOD_TARGET, ...patch }), re));
}
