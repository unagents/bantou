// test の流しの入口が呼ぶ（center・server・agent-bridge の npm test、.github/ci の各 job。run.mjs 経由も同じ）。本物の claude・codex を test から起こさせない。
// PATH の先頭と、固定候補の `$HOME/.local/bin` に、呼ばれたら「本物が起動された」と文に出して rc 99 で終わる実行 file を置く。
// 子の test の process は、この process の環境を引き継ぐ。test が自分で PATH の先頭へ偽を置く物（fixture）は、そちらが先に当たるので変わらない。
// 利用者の製品の動きには影響しない（test の流しだけで、src は触らない）。置き場は終わりに消す。
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export function guardRealClis() {
  const root = mkdtempSync(join(tmpdir(), "cli-guard-"));
  const bin = join(root, "bin");
  const home = join(root, "home");
  const homeBin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(homeBin, { recursive: true });
  for (const name of ["claude", "codex"]) {
    const body = `#!/bin/sh\necho "本物の ${name} が test から起動された（引数: $*）。test は偽の実行 file（test/fixtures）で閉じる。scripts/test-guard/cli-guard.mjs" >&2\nexit 99\n`;
    for (const dir of [bin, homeBin]) {
      writeFileSync(join(dir, name), body);
      chmodSync(join(dir, name), 0o755);
    }
  }
  process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  process.env.HOME = home; // `~/.local/bin/claude` の固定候補にも、本物ではなく番人が当たる
  process.env.SHELL = "/bin/sh"; // login shell の探索が、利用者の profile の PATH へ行かない
  process.env.BANTOU_TEST_CLI_GUARD = root;
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** 番人つきで子を流す（この process の環境は変えない。子の環境だけを替える）。置き場は終わりに消す。 */
export function guardedEnv(base = process.env) {
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, SHELL: process.env.SHELL, G: process.env.BANTOU_TEST_CLI_GUARD };
  const root = guardRealClis();
  const env = { ...process.env };
  const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  restore("PATH", saved.PATH); restore("HOME", saved.HOME); restore("SHELL", saved.SHELL); restore("BANTOU_TEST_CLI_GUARD", saved.G);
  return { root, env: { ...base, PATH: env.PATH, HOME: env.HOME, SHELL: env.SHELL, BANTOU_TEST_CLI_GUARD: root } };
}
