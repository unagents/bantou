import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error 型の無い .mjs の script
import { assertNoSymlinks } from "../../../../scripts/jai-sdk.mjs";

test("展開した物の中の symlink（深い所も・dir への link も）は断る。通常の file だけなら通る", () => {
  const d = mkdtempSync(join(tmpdir(), "jai-sym-"));
  try {
    mkdirSync(join(d, "a", "b"), { recursive: true });
    writeFileSync(join(d, "a", "b", "f"), "x");
    assert.doesNotThrow(() => assertNoSymlinks(d));
    symlinkSync("/etc", join(d, "a", "b", "link"));
    assert.throws(() => assertNoSymlinks(d), /symlink/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
