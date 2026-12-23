// JAI の実行子の entry を npm package に同梱する形の確かめ（#131）。SDK・認証・本物の JAI は使わない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JAI_SESSION_ENTRY_ENV, JAI_SESSION_ENTRY_FILE, applyJaiSessionEntry } from "../../../../bin/jai-entry.mjs";

const pkgDir = fileURLToPath(new URL("../../../../", import.meta.url));

test("entry が在れば、binDir からの絶対 path を入れ、外から渡された値を上書きする", () => {
  const dir = mkdtempSync(join(tmpdir(), "bantou-jai-entry-"));
  try {
    writeFileSync(join(dir, JAI_SESSION_ENTRY_FILE), "");
    const env: Record<string, string | undefined> = { [JAI_SESSION_ENTRY_ENV]: "/outside/evil.mjs" };
    const entry = applyJaiSessionEntry(dir, env);
    assert.equal(entry, join(dir, "jai-session.mjs"));
    assert.ok(isAbsolute(entry!));
    assert.equal(env.BANTOU_JAI_SESSION_ENTRY, entry);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("entry が無ければ、外から渡された値を消す（JAI を載せない側へ倒す）", () => {
  const dir = mkdtempSync(join(tmpdir(), "bantou-jai-entry-"));
  try {
    const env: Record<string, string | undefined> = { [JAI_SESSION_ENTRY_ENV]: "/outside/evil.mjs" };
    assert.equal(applyJaiSessionEntry(dir, env), null);
    assert.equal(JAI_SESSION_ENTRY_ENV in env, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("package.json: bin を同梱し、build・dev・prepack が先に実行子を作る。bantou.mjs は自分の binDir で entry を決める", () => {
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  assert.ok(pkg.files.includes("bin"));
  for (const name of ["build", "dev", "prepack"]) assert.ok(pkg.scripts[name].startsWith("node scripts/build-jai-session.mjs && "), name);
  assert.equal(pkg.scripts["build:jai-session"], "node scripts/build-jai-session.mjs");
  assert.equal(JSON.stringify(pkg.dependencies ?? {}).includes("@jai-tools"), false);
  const bantou = readFileSync(join(pkgDir, "bin", "bantou.mjs"), "utf8");
  assert.match(bantou, /applyJaiSessionEntry\(binDir\)/);
  assert.equal(/process\.env\.BANTOU_JAI_SESSION_ENTRY/.test(bantou), false);
});

const built = join(pkgDir, "bin", JAI_SESSION_ENTRY_FILE);
test("作った実行子は node で起動でき、SDK の module を含まない（未 build なら skip）", { skip: !existsSync(built) }, () => {
  const src = readFileSync(built, "utf8");
  assert.equal(/node_modules\/@jai-tools\/agent-sdk\/|@jai-tools\/agent-sdk\/dist\//.test(src), false);
  // agent の無い start は、SDK を読む前に断られる（SDK・認証に触れない）
  const r = spawnSync(process.execPath, [built], { input: JSON.stringify({ op: "start", options: {} }) + "\n", encoding: "utf8", timeout: 20000 });
  const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines, [{ t: "error", kind: "internal", message: "Missing SDK agent" }, { t: "end" }]);
  assert.equal(r.status, 1);
});
