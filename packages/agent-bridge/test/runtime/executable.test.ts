import assert from "node:assert/strict";
import { it } from "node:test";
import { findInPath, findViaLoginShell, type ExecutableResolveDeps } from "../../src/runtime/executable/index.ts";
import { TRUNCATE_OVER_BYTES, truncateLarge } from "../../src/runtime/normalize.ts";

const deps = (over: Partial<ExecutableResolveDeps> = {}): ExecutableResolveDeps => ({
  exec: async () => "noise\n/usr/local/bin/foo\n",
  isExecutable: async (p) => p === "/usr/local/bin/foo" || p === "/b/foo",
  env: { SHELL: "/bin/zsh", PATH: "rel:/a:/b" },
  home: "/home/x",
  ...over,
});

it("findViaLoginShell: 名前は引数。最後の絶対 path を使う", async () => {
  assert.equal(await findViaLoginShell("foo", deps(), () => {}), "/usr/local/bin/foo");
  assert.equal(await findViaLoginShell("foo", deps({ allowLoginShell: false }), () => {}), null);
  assert.equal(await findViaLoginShell("foo", deps({ exec: async () => { throw new Error("x"); } }), () => {}), null);
});

it("findInPath: 相対 dir は無視、最初の実行可能", async () => {
  assert.equal(await findInPath("foo", deps()), "/b/foo");
});

it("truncateLarge: 小さければそのまま、大きければ先頭だけ", () => {
  assert.deepEqual(truncateLarge("a"), { value: "a" });
  const r = truncateLarge("x".repeat(TRUNCATE_OVER_BYTES + 1));
  assert.equal(r.truncated, true);
});
