// 0.1.103: bantou-center.app keeps a bantou-pty-wrapper stub (updaters of 0.1.101 and earlier require it),
// while this version's updater does not. Static checks, they run on Linux too.
// Run: node --test packages/center-app/test/bundle-compat.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(here, "..", ...p), "utf8");

test("center-app externalBin ships center and the pty-wrapper stub", () => {
  const conf = JSON.parse(read("src-tauri", "tauri.conf.json"));
  assert.deepEqual(conf.bundle.externalBin, [
    "../../desktop/src-tauri/binaries/bantou-center",
    "../../desktop/src-tauri/binaries/bantou-pty-wrapper",
  ]);
});

test("this version's updater does not require bantou-pty-wrapper", () => {
  assert.equal(read("scripts", "update-center.sh").includes("bantou-pty-wrapper"), false);
});

test("the sidecar build stages the stub from packages/legacy-wrapper-stub", () => {
  const src = readFileSync(join(here, "..", "..", "desktop", "scripts", "build-sidecar.ts"), "utf8");
  assert.match(src, /legacy-wrapper-stub/);
  assert.match(src, /bantou-pty-wrapper-\$\{triple\}/);
});
