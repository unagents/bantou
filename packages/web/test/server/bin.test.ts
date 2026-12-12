import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../../bin/bantou-web.mjs", import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", env: { ...process.env, BANTOU_WEB_CONFIG: "" } });

test("bin: --config 無しは 0 でない code と usage", () => {
  const r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--config <path> が要る/);
});

test("bin: --config の値が無いのは 0 でない code", () => {
  const r = run("--config");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--config に path が要る/);
});

test("bin: 知らない引数は 0 でない code", () => {
  const r = run("--bogus");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /知らない引数: --bogus/);
});

test("bin: config の file が無い時は訳と絶対 path を 1 行で出す", () => {
  const dir = mkdtempSync(join(fileURLToPath(new URL(".", import.meta.url)), ".bin-test-"));
  try {
    const missing = join(dir, "missing.json");
    const r = run("--config", missing);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim(), `bantou-web: config の file を読めない（ENOENT）: ${missing}`);
    assert.equal(r.stdout, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bin: 誤りの文に token の値を出さない", () => {
  const dir = mkdtempSync(join(fileURLToPath(new URL(".", import.meta.url)), ".bin-test-"));
  try {
    const cfg = join(dir, "c.json");
    writeFileSync(cfg, JSON.stringify({ center: { url: "https://center.example.invalid/mcp", token: "secret-token-value" } }), { mode: 0o600 });
    const r = run("--config", cfg, "--bogus");
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr + r.stdout, /secret-token-value/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bin: --help と --version は 0", () => {
  const h = run("--help");
  assert.equal(h.status, 0);
  assert.match(h.stdout, /--config <path>/);
  const v = run("--version");
  assert.equal(v.status, 0);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+/);
});
