// agents.json の保存: 知らない key の引継ぎ・symlink・途中で落ちた時（#10）
import assert from "node:assert/strict";
import { closeSync, existsSync, readdirSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { atomicWriteSync, resolveWriteTarget, type AtomicOps } from "../src/atomic-file.js";
import { migrateAgentsV2 } from "../src/agents-migrate.js";
import { createNamedAgentStore } from "../src/named-agents.js";

let dir: string;
beforeEach(() => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, "durable-"));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const rd = (p: string) => readFileSync(p, "utf8");
const row = (id: string, at: string) => ({ id, name: id, kind: "claude", createdAt: at, home: "own", method: null });

test("移行: defaultAgentId と知らない top-level の key を引き継ぐ", () => {
  writeFileSync(join(dir, "agents.json"), JSON.stringify({ version: 1, agents: [row("a-1", "2026-01-01T00:00:00.000Z")], defaultAgentId: "a-1", future: { x: [1] }, note: "n" }));
  assert.equal(migrateAgentsV2({ dir }), "migrated");
  const j = JSON.parse(rd(join(dir, "agents.json")));
  assert.equal(j.version, 2);
  assert.equal(j.defaultAgentId, "a-1");
  assert.deepEqual(j.future, { x: [1] });
  assert.equal(j.note, "n");
});

test("store: 読んだ時に在った知らない key を、書き戻しても残す。行と既定は壊れない", async () => {
  const f = join(dir, "agents.json");
  writeFileSync(f, JSON.stringify({ version: 2, agents: [row("a-1", "2026-01-01T00:00:00.000Z"), row("a-2", "2026-01-02T00:00:00.000Z")], defaultAgentId: "a-2", future: { k: 1 } }));
  const store = createNamedAgentStore({ dir } as never);
  await store.setDefault("a-1");
  const j = JSON.parse(rd(f));
  assert.deepEqual(j.future, { k: 1 });
  assert.equal(j.agents.length, 2);
  assert.equal(j.defaultAgentId, "a-1");
  await store.update("a-2", { name: "renamed" });
  const k = JSON.parse(rd(f));
  assert.deepEqual(k.future, { k: 1 });
  assert.equal(k.defaultAgentId, "a-1");
  assert.equal(k.agents.find((a: { id: string }) => a.id === "a-2").name, "renamed");
});

test("symlink: 指す先の実体に書き、link は残る", () => {
  const real = join(dir, "real"); mkdirSync(real);
  writeFileSync(join(real, "agents.json"), "old");
  const link = join(dir, "agents.json");
  symlinkSync("real/agents.json", link);
  atomicWriteSync(link, "new");
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(readlinkSync(link), "real/agents.json");
  assert.equal(rd(join(real, "agents.json")), "new");
  assert.deepEqual(readdirNoTmp(real), ["agents.json"]);
});

test("symlink: 2 段の link も実体まで辿る", () => {
  writeFileSync(join(dir, "t"), "old");
  symlinkSync("t", join(dir, "l1"));
  symlinkSync("l1", join(dir, "l2"));
  atomicWriteSync(join(dir, "l2"), "new");
  assert.ok(lstatSync(join(dir, "l2")).isSymbolicLink());
  assert.equal(rd(join(dir, "t")), "new");
});

test("symlink: 先が無い（宙に浮いた link）時は、先の path に作る。link は残る", () => {
  const link = join(dir, "agents.json");
  symlinkSync("made.json", link);
  assert.equal(resolveWriteTarget(link), join(dir, "made.json"));
  atomicWriteSync(link, "x");
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(rd(join(dir, "made.json")), "x");
});

test("symlink: 先の dir が無ければ投げて、link も何も変えない", () => {
  const link = join(dir, "agents.json");
  symlinkSync("nodir/agents.json", link);
  assert.throws(() => atomicWriteSync(link, "x"), /dir が無い/);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(existsSync(join(dir, "nodir")), false);
});

test("symlink: 輪は投げる", () => {
  symlinkSync("b", join(dir, "a")); symlinkSync("a", join(dir, "b"));
  assert.throws(() => atomicWriteSync(join(dir, "a"), "x"), /輪/);
});

test("symlink: 別の file system（/dev/shm）の先でも、link は残り、先に原子的に書く", { skip: !existsSync("/dev/shm") }, () => {
  const other = mkdtempSync("/dev/shm/bantou-durable-");
  try {
    const crossFs = statSync(other).dev !== statSync(dir).dev;
    writeFileSync(join(other, "agents.json"), "old");
    const link = join(dir, "agents.json");
    symlinkSync(join(other, "agents.json"), link);
    atomicWriteSync(link, "new");
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(rd(join(other, "agents.json")), "new");
    assert.deepEqual(readdirNoTmp(other), ["agents.json"]);
    assert.equal(typeof crossFs, "boolean");
  } finally { rmSync(other, { recursive: true, force: true }); }
});

function readdirNoTmp(d: string): string[] {
  return readdirSync(d).filter((n) => !n.endsWith(".tmp"));
}

// 途中で落ちた時: 書き込みの関数を差し替え、再起動の後（= 読み直し）に前か新しいかのどちらかが完全に在る
class Crash extends Error {}
type Point = "after-open" | "mid-write" | "before-fsync" | "after-fsync" | "before-rename" | "after-rename";
function opsCrashingAt(point: Point): AtomicOps {
  const o: AtomicOps = { openSync, writeSync, fsyncSync, closeSync, renameSync };
  if (point === "after-open") o.openSync = ((...a: Parameters<typeof openSync>) => { const fd = openSync(...a); throw Object.assign(new Crash("after-open"), { fd }); }) as typeof openSync;
  if (point === "mid-write") o.writeSync = ((fd: number, b: NodeJS.ArrayBufferView, off?: number) => { writeSync(fd, b, off ?? 0, Math.max(1, Math.floor((b.byteLength - (off ?? 0)) / 2))); throw new Crash("mid-write"); }) as unknown as typeof writeSync;
  if (point === "before-fsync") o.fsyncSync = (() => { throw new Crash("before-fsync"); }) as typeof fsyncSync;
  if (point === "after-fsync") o.fsyncSync = ((fd: number) => { fsyncSync(fd); throw new Crash("after-fsync"); }) as typeof fsyncSync;
  if (point === "before-rename") o.renameSync = (() => { throw new Crash("before-rename"); }) as typeof renameSync;
  if (point === "after-rename") o.renameSync = ((a: string, b: string) => { renameSync(a, b); throw new Crash("after-rename"); }) as typeof renameSync;
  return o;
}

const OLD = JSON.stringify({ version: 2, agents: [row("a-1", "2026-01-01T00:00:00.000Z")] }) + "\n";
const NEW = JSON.stringify({ version: 2, agents: [row("a-1", "2026-01-01T00:00:00.000Z"), row("a-2", "2026-01-02T00:00:00.000Z")] }, null, 2) + "\n";

for (const point of ["after-open", "mid-write", "before-fsync", "after-fsync", "before-rename", "after-rename"] as Point[]) {
  for (const viaLink of [false, true]) {
    test(`途中で落ちる（${point}${viaLink ? "・symlink 経由" : ""}）: 再起動の後に前か新しい内容のどちらかが完全に在る`, async () => {
      const real = join(dir, "agents.json");
      writeFileSync(real, OLD);
      const target = viaLink ? join(dir, "link.json") : real;
      if (viaLink) symlinkSync("agents.json", target);
      assert.throws(() => atomicWriteSync(target, NEW, opsCrashingAt(point)), (e) => e instanceof Crash || e instanceof Error);
      // 再起動: store が読み直せる
      const store = createNamedAgentStore({ dir } as never);
      const rows = await store.list();
      const raw = rd(real);
      assert.ok(raw === OLD || raw === NEW, `中途半端な内容: ${raw}`);
      assert.equal(rows.length, raw === NEW ? 2 : 1);
      if (viaLink) assert.ok(lstatSync(target).isSymbolicLink());
      assert.equal(point === "after-rename" ? raw : OLD === raw ? raw : "", point === "after-rename" ? NEW : OLD);
    });
  }
}
void closeSync; void dirname;
