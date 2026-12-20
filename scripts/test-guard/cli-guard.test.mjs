// 番人（cli-guard.mjs・run.mjs）が働いている事の test: 偽の claude が rc 99 と文を返す・終わりに一時 dir が消える・親の環境を替えない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RUN = fileURLToPath(new URL("./run.mjs", import.meta.url));

test("番人: claude・codex は rc 99 と文を返し、終わりに一時 dir が消える", () => {
  for (const name of ["claude", "codex"]) {
    const r = spawnSync(process.execPath, [RUN, "sh", "-c", `${name} --version; echo "rc=$?" >&2; echo "$BANTOU_TEST_CLI_GUARD" >&2; $HOME/.local/bin/${name} x`], { encoding: "utf8" });
    assert.equal(r.status, 99, r.stderr);
    assert.match(r.stderr, new RegExp(`本物の ${name} が test から起動された（引数: --version）`));
    assert.match(r.stderr, /rc=99/);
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

test("番人: 子の終了 code をそのまま返す", () => {
  assert.equal(spawnSync(process.execPath, [RUN, "sh", "-c", "exit 7"]).status, 7);
});
