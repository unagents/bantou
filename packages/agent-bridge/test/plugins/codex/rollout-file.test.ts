import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createRolloutTail } from "../../../src/plugins/codex/rollout-file.js";
import { wasReplaced } from "../../../src/plugins/shared/file-identity.js";

const tmp = (t: TestContext): string => {
  const d = mkdtempSync(join(tmpdir(), "rollout-file-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

test("消えている間に read() が走り、同じ内容か大きい内容で戻っても、次の read() は replaced: true（E）", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  writeFileSync(path, "a\nb\n");
  const tail = createRolloutTail(path);
  assert.deepEqual((await tail.read()).lines, ["a", "b"]);
  rmSync(path);
  assert.equal((await tail.read()).ok, false);
  assert.equal((await tail.read()).ok, false); // 続けて無くても覚えている
  writeFileSync(path, "a\nb\nc\n");
  assert.deepEqual(await tail.read(), { ok: true, replaced: true, lines: ["a", "b", "c"] });
  appendFileSync(path, "d\n");
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: ["d"] }); // 戻った後は追記として読む
});

test("始めから無かった file が初めて現れた時は、replaced: false", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  const tail = createRolloutTail(path);
  assert.equal((await tail.read()).ok, false);
  writeFileSync(path, "a\n");
  assert.deepEqual(await tail.read(), { ok: true, replaced: false, lines: ["a"] });
});

test("更新時刻が変わっていれば、同じ inode・同じ大きさで先頭の小さい file の書き換えも読み直す（C）", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  writeFileSync(path, "1\n2\n");
  utimesSync(path, 1000, 1000);
  const tail = createRolloutTail(path);
  assert.deepEqual((await tail.read()).lines, ["1", "2"]);
  writeFileSync(path, "a\nb\n"); // 同じ inode・同じ大きさ
  utimesSync(path, 2000, 2000);
  assert.deepEqual(await tail.read(), { ok: true, replaced: true, lines: ["a", "b"] });
});

test("先頭は同じで縮んだ file は、置き換わりとして頭から読む（B）", async (t) => {
  const path = join(tmp(t), "a.jsonl");
  const first = "x".repeat(99) + "\n"; // 先頭の 64 byte より長い
  writeFileSync(path, first + first);
  const tail = createRolloutTail(path);
  assert.equal((await tail.read()).lines.length, 2);
  truncateSync(path, 120); // 先頭の 64 byte は同じ。前に読んだ位置（200）より小さい
  const r = await tail.read();
  assert.equal(r.replaced, true);
  assert.deepEqual(r.lines, ["x".repeat(99)]);
});

test("wasReplaced: 先頭の byte・inode が同じでも、前の位置より小さければ置き換わり（B）", () => {
  const head = Buffer.from("abc");
  const prev = { dev: 1, ino: 2, head };
  assert.equal(wasReplaced(prev, { dev: 1, ino: 2, size: 10 }, 10, head), false);
  assert.equal(wasReplaced(prev, { dev: 1, ino: 2, size: 9 }, 10, head), true);
});

test("消えて、別の file が rename で入った時も replaced: true", async (t) => {
  const dir = tmp(t);
  const path = join(dir, "a.jsonl");
  writeFileSync(path, "a\n");
  const tail = createRolloutTail(path);
  await tail.read();
  renameSync(path, join(dir, "gone"));
  await tail.read();
  renameSync(join(dir, "gone"), path);
  assert.equal((await tail.read()).replaced, true);
});
