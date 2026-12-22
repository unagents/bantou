import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = pathToFileURL(join(fileURLToPath(import.meta.url), "..", "..", "..", "..", "scripts", "jai", "sdk.mjs")).href;
const checkNo = join(fileURLToPath(import.meta.url), "..", "..", "..", "..", "scripts", "jai", "check-no-jai-sdk.mjs");

/** 今の固定の版（scripts/jai/sdk.lock.json）。helper の既定はこれに合わせる。 */
const PINNED: string = JSON.parse(readFileSync(join(fileURLToPath(import.meta.url), "..", "..", "..", "..", "scripts", "jai", "sdk.lock.json"), "utf8")).version;

const lockOf = (sha: string, version = PINNED) => ({
  package: "@jai-tools/agent-sdk",
  version,
  sha256: sha,
  zod: { version: "0.0.0", integrity: "sha512-unused" },
});

/** scripts/ は package の外。別 process で placeJaiSdk を呼ぶ（gh は tgz 指定時に使わない）。 */
function place(tgz: string, root: string, lock: ReturnType<typeof lockOf>) {
  const code = `
    const m = await import(process.env.T_SCRIPT);
    const lock = JSON.parse(process.env.T_LOCK);
    try {
      await m.placeJaiSdk({ lock, root: process.env.T_ROOT, tgz: process.env.T_TGZ, log() {} });
      console.log("OK");
    } catch (e) {
      console.log("ERR " + (e && e.message ? e.message : e));
      process.exitCode = 1;
    }
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    env: { ...process.env, T_SCRIPT: script, T_TGZ: tgz, T_ROOT: root, T_LOCK: JSON.stringify(lock) },
  });
}

test("SDK place: SHA-256 が固定と違う tgz は置かず拒否する（合成。取得しない）", () => {
  const d = mkdtempSync(join(tmpdir(), "jai-hash-"));
  try {
    const tgz = join(d, "bad.tgz");
    writeFileSync(tgz, "not-the-pinned-sdk");
    const r = place(tgz, join(d, "root"), lockOf("0".repeat(64)));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /SHA-256 が固定の値と違う/);
    assert.equal(readFileSync(tgz, "utf8"), "not-the-pinned-sdk");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("SDK place: hash が合っても package の版が固定と違えば拒否する（合成 tgz）", () => {
  const d = mkdtempSync(join(tmpdir(), "jai-ver-"));
  try {
    const src = join(d, "src");
    mkdirSync(join(src, "dist"), { recursive: true });
    writeFileSync(join(src, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: "9.9.9" }));
    writeFileSync(join(src, "dist", "index.js"), "export {};\n");
    writeFileSync(join(src, "model-catalog.json"), JSON.stringify({
      schemaVersion: 1,
      recommendedModelId: "m",
      models: [{ id: "m", label: "M", value: "m" }],
    }));
    const tgz = join(d, "fake.tgz");
    const tar = spawnSync("tar", ["-czf", tgz, "-C", src, "."], { encoding: "utf8" });
    assert.equal(tar.status, 0, tar.stderr);
    const sha = createHash("sha256").update(readFileSync(tgz)).digest("hex");
    // lock の版はわざと旧版（0.1.19）で固定する: tgz の版（9.9.9）が lock と違えば、lock がどの版でも断る
    const r = place(tgz, join(d, "root"), lockOf(sha, "0.1.19"));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /package の名前か版が、固定 file と違う/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("SDK 成果物検査: 合成 dir に model-catalog.json が在れば失敗、名前が無ければ成功（実 SDK は読まない）", () => {
  const d = mkdtempSync(join(tmpdir(), "jai-pack-"));
  try {
    const clean = join(d, "clean");
    const dirty = join(d, "dirty");
    mkdirSync(clean);
    mkdirSync(dirty);
    writeFileSync(join(clean, "readme.txt"), "ok");
    writeFileSync(join(dirty, "model-catalog.json"), "{}");
    const ok = spawnSync(process.execPath, [checkNo, "--no-sdk", clean], { encoding: "utf8" });
    const bad = spawnSync(process.execPath, [checkNo, "--no-sdk", dirty], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout + bad.stderr, /model-catalog/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
