import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// scripts/ は package の外。境界の検査に触れないよう、別の process で読む（path は env で渡す。script は argv[1] を path と読むので引数に置かない）
const script = pathToFileURL(join(fileURLToPath(import.meta.url), "..", "..", "..", "..", "..", "scripts", "jai-sdk.mjs")).href;
const check = (dir: string) => spawnSync(process.execPath, ["--input-type=module", "-e", "const m = await import(process.env.T_SCRIPT); m.assertNoSymlinks(process.env.T_DIR);"], { encoding: "utf8", env: { ...process.env, T_SCRIPT: script, T_DIR: dir } });

test("展開した物の中の symlink（深い所も・dir への link も）は断る。通常の file だけなら通る", () => {
  const d = mkdtempSync(join(tmpdir(), "jai-sym-"));
  try {
    mkdirSync(join(d, "a", "b"), { recursive: true });
    writeFileSync(join(d, "a", "b", "f"), "x");
    assert.equal(check(d).status, 0);
    symlinkSync("/etc", join(d, "a", "b", "link"));
    const r = check(d);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /symlink/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
