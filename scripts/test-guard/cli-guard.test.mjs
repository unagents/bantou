// 番人（cli-guard.mjs・run.mjs）が働いている事の test: 偽の claude が rc 99 と文を返す・終わりに一時 dir が消える・親の環境を替えない。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RUN = fileURLToPath(new URL("./run.mjs", import.meta.url));

test("番人: claude・codex は rc 99 と文を返し、終わりに一時 dir が消える", () => {
  for (const name of ["claude", "codex"]) {
    const r = spawnSync(process.execPath, [RUN, "sh", "-c", `${name} --version; echo "rc=$?" >&2; echo "$BANTOU_TEST_CLI_GUARD" >&2; echo "shell=$SHELL" >&2; $HOME/.local/bin/${name} x`], { encoding: "utf8", env: { ...process.env, SHELL: "/bin/bash" } });
    assert.equal(r.status, 99, r.stderr);
    assert.match(r.stderr, new RegExp(`本物の ${name} が test から起動された（引数: --version）`));
    assert.match(r.stderr, /rc=99/);
    assert.match(r.stderr, /shell=\/bin\/sh/, "SHELL を /bin/sh にしていない");
    assert.match(r.stderr, new RegExp(`本物の ${name} が test から起動された（引数: x）`), "$HOME/.local/bin の固定候補に番人が当たっていない");
    const dir = r.stderr.split("\n").find((l) => l.startsWith("/") && l.includes("cli-guard-"));
    assert.ok(dir, `番人の dir が見えない: ${r.stderr}`);
    assert.equal(existsSync(dir), false, "終わりに一時 dir が消えていない");
  }
});

test("番人: 親の PATH・HOME・SHELL を書き換えない（子の環境だけを替える）", async () => {
  const before = { PATH: process.env.PATH, HOME: process.env.HOME, SHELL: process.env.SHELL, G: process.env.BANTOU_TEST_CLI_GUARD };
  const { guardedEnv } = await import("./cli-guard.mjs");
  const { rmSync } = await import("node:fs");
  const { root, env } = guardedEnv();
  try {
    assert.deepEqual({ PATH: process.env.PATH, HOME: process.env.HOME, SHELL: process.env.SHELL, G: process.env.BANTOU_TEST_CLI_GUARD }, before);
    assert.notEqual(env.HOME, before.HOME);
    assert.ok(env.PATH.startsWith(root));
    assert.equal(env.SHELL, "/bin/sh");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run.mjs: 子の終了 code と signal を伝える。落ちた子・signal で終わった子を成功として返さない", () => {
  const run = (...a) => spawnSync(process.execPath, [RUN, ...a], { encoding: "utf8" });
  assert.equal(run("sh", "-c", "exit 7").status, 7);
  assert.equal(run("sh", "-c", "exit 0").status, 0);
  assert.equal(run("sh", "-c", "kill -TERM $$").status, 128 + 15, "signal で終わった子が成功として返った");
  assert.equal(run("sh", "-c", "kill -KILL $$").status, 128 + 9);
  // 落ちた test（node:test の失敗は rc 1）
  assert.equal(run(process.execPath, "-e", "require('node:test')('x', () => { throw new Error('boom'); })").status, 1);
  assert.notEqual(run("/nonexistent-command-xyz").status, 0);
});

// in-process の入口（packages/center/scripts/test.mjs・.github/ci/center-test.mjs が使う guardRealClis + runChild）が、Ctrl-C・SIGTERM で一時 dir を消してから終わる
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  test(`番人（in-process）: ${sig} で一時 dir を消してから 128+番号で終わる`, async () => {
    const lib = fileURLToPath(new URL("./cli-guard.mjs", import.meta.url));
    const src = `import { guardRealClis, runChild } from ${JSON.stringify(lib)};
      const root = guardRealClis(); console.log("ROOT " + root);
      await runChild(process.execPath, ["-e", "console.log('CHILD ' + process.pid); setInterval(() => {}, 1000)"]);
      console.log("NOT-REACHED");`;
    const p = spawn(process.execPath, ["--input-type=module", "-e", src], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    const ready = new Promise((res) => p.stdout.on("data", (d) => { out += d; if (out.includes("CHILD")) res(); }));
    const exited = new Promise((res) => p.on("exit", (c, s) => res({ c, s })));
    await ready;
    const root = out.split("\n").find((l) => l.startsWith("ROOT "))?.slice(5);
    assert.ok(root && existsSync(root), `番人の dir が無い: ${out}`);
    const kid = Number(out.match(/CHILD (\d+)/)?.[1]);
    p.kill(sig);
    const { c } = await exited;
    try { process.kill(kid, "SIGKILL"); } catch {} // 番人が働かない時に、子を残さない
    assert.equal(c, code);
    assert.equal(existsSync(root), false, "一時 dir が残った");
    assert.ok(!out.includes("NOT-REACHED"));
  }, { timeout: 20000 });
}

test("番人（in-process）: runChild は落ちた子を成功として返さない", () => {
  const lib = fileURLToPath(new URL("./cli-guard.mjs", import.meta.url));
  const src = `import { guardRealClis, runChild } from ${JSON.stringify(lib)}; guardRealClis();
    const a = await runChild("sh", ["-c", "exit 3"]); const b = await runChild("sh", ["-c", "exit 0"]); const c = await runChild("/nonexistent-xyz", []);
    process.exit(a === false && b === true && c === false ? 0 : 1);`;
  assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", src]).status, 0);
});
