import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { clearVersionCache, runVersionLimited, versionRunStats, VERSION_MAX_CONCURRENT } from "../src/named-agents.js";

// 一時物は package の中（/tmp を使わない）。
let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "version-limit-"));
  clearVersionCache();
});
afterEach(async () => { clearVersionCache(); await rm(dir, { recursive: true, force: true }); });

test("--version の同時数は 2 まで。同じ path は覚えた結果を返す", async () => {
  const log = join(dir, "log");
  const exes: string[] = [];
  for (let i = 0; i < 6; i++) {
    const p = join(dir, `exe${i}`);
    // 起きた時と終わる時に印を書き、同時に動いた数を後で数える
    await writeFile(p, `#!/bin/sh\necho "+" >> '${log}'\nsleep 0.2\necho "-" >> '${log}'\necho '2.1.337 (Claude Code)'\n`);
    await chmod(p, 0o755);
    exes.push(p);
  }
  const before = versionRunStats().spawned;
  const outs = await Promise.all([...exes, exes[0]!, exes[0]!].map((p) => runVersionLimited(p)));
  assert.equal(outs.every((o) => o.includes("2.1.337")), true);
  assert.equal(versionRunStats().spawned - before, 6, "同じ path は 1 回だけ起こす");
  let cur = 0; let max = 0;
  for (const l of (await readFile(log, "utf8")).split("\n")) { if (l === "+") max = Math.max(max, ++cur); else if (l === "-") cur--; }
  assert.equal(max <= VERSION_MAX_CONCURRENT, true, `同時数 ${max}`);
  // 覚えの中は起こさない
  await runVersionLimited(exes[1]!);
  assert.equal(versionRunStats().spawned - before, 6);
  assert.equal(versionRunStats().active, 0);
});

test("timeout の時は子の process の group ごと止める", { timeout: 15000 }, async () => {
  const pidf = join(dir, "pid");
  const p = join(dir, "hang");
  // 孫を残して自分も待ち続ける実行 file
  await writeFile(p, `#!/bin/sh\nsleep 30 &\necho $! > '${pidf}'\nwait\n`);
  await chmod(p, 0o755);
  await assert.rejects(runVersionLimited(p), /timeout/);
  const pid = Number((await readFile(pidf, "utf8")).trim());
  await new Promise((r) => setTimeout(r, 200));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  assert.equal(alive, false, "孫の process が残っていない");
  assert.equal(versionRunStats().active, 0);
});

test("L2・L4: path の半角の空白は許し、改行・タブ・制御文字・向きを変える文字は断る。名前の C1 と向きを変える文字は断る", async () => {
  const { validatePathString, validateName } = await import("../src/named-agents.js");
  assert.equal(validatePathString("/Applications/My Tools/claude"), null);
  for (const p of ["/a/b\nc", "/a/b\tc", "/a/\u0085b", "/a/‮b", "/a/⁦b", "/a/　b"]) assert.notEqual(validatePathString(p), null, JSON.stringify(p));
  assert.equal(validateName("work agent"), null);
  for (const n of ["a\u0085b", "a‮b", "a⁩b", "a\u009fb"]) assert.notEqual(validateName(n), null, JSON.stringify(n));
});
