// scripts/check-center-app-compat.sh (desktop): 0 件・取り出せない形・stub 無し は FAIL、揃った app は PASS。Linux で模した app / update-center.sh で流す。
// Run: node --test packages/center-app/test/check-center-app-compat.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const real = join(here, "..", "..", "desktop", "scripts", "check-center-app-compat.sh");
const LABEL = "jp.grrow.bantou-center";
let tmp, repo;

const git = (...a) => {
  const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};
// 模した update-center.sh を持つ tag を作る
const mkTag = (tag, body) => {
  mkdirSync(join(repo, "packages/center-app/scripts"), { recursive: true });
  writeFileSync(join(repo, "packages/center-app/scripts/update-center.sh"), body);
  git("add", "-A");
  git("commit", "-q", "-m", tag);
  git("tag", tag);
};
const mkApp = (name, { stub = true } = {}) => {
  const app = join(tmp, name);
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents/Library/LaunchAgents"), { recursive: true });
  for (const f of ["bantou-center-app", "bantou-center"]) writeFileSync(join(app, "Contents/MacOS", f), "");
  writeFileSync(join(app, `Contents/Library/LaunchAgents/${LABEL}.plist`), "");
  if (stub) {
    const p = join(app, "Contents/MacOS/bantou-pty-wrapper");
    writeFileSync(p, "#!/bin/sh\necho stub >&2\nexit 1\n");
    chmodSync(p, 0o755);
  }
  return app;
};
// 模した app には署名が無く、macOS の本物の codesign は正しく弾く。script の確かめは弱めず、test では PATH の先に置いた偽の codesign（常に成功）で署名の段を通す。
let fakeBin, failBin;
const run = (app, tag, bin = fakeBin) =>
  spawnSync("bash", [join(repo, "packages/desktop/scripts/check-center-app-compat.sh"), app, tag], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });

before(() => {
  tmp = mkdtempSync(join(here, ".tmp-compat-"));
  repo = join(tmp, "repo");
  fakeBin = join(tmp, "fakebin");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(join(fakeBin, "codesign"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(fakeBin, "codesign"), 0o755);
  failBin = join(tmp, "failbin");
  mkdirSync(failBin, { recursive: true });
  writeFileSync(join(failBin, "codesign"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(failBin, "codesign"), 0o755);
  mkdirSync(join(repo, "packages/desktop/scripts"), { recursive: true });
  copyFileSync(real, join(repo, "packages/desktop/scripts/check-center-app-compat.sh"));
  git("init", "-q");
  mkTag("t-good", 'for f in Contents/MacOS/bantou-center-app Contents/MacOS/bantou-center "Contents/Library/LaunchAgents/${LABEL}.plist"; do\n  :\ndone\n');
  mkTag("t-empty", "for f in ; do Contents/MacOS\ndone\n");
  mkTag("t-nolist", "echo no loop here Contents/MacOS\n");
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test("0 件の一覧は FAIL (rc 1)", () => {
  const r = run(mkApp("a-zero"), "t-empty");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /0 件|取り出せない/); // 空の一覧は抽出の段階で落ちる（0 件 guard は多重防御）
});

test("一覧を取り出せない形は FAIL (rc 1)", () => {
  const r = run(mkApp("a-nolist"), "t-nolist");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /取り出せない/);
});

test("stub が無い app は FAIL (rc 1)", () => {
  const r = run(mkApp("a-nostub", { stub: false }), "t-good");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /FAIL stub/);
});

test("揃った app は PASS (rc 0)", () => {
  const r = run(mkApp("a-ok"), "t-good");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS/);
});

test("codesign が失敗を返す（偽の codesign が exit 1）app は FAIL (rc 1)", () => {
  const r = run(mkApp("a-badsign"), "t-good", failBin);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /FAIL codesign/);
});
