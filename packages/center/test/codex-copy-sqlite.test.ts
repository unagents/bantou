// codex の会話の sqlite の写し（copyCodexHome）。配る center の runtime は bun なので、node の組と bun の組（scripts/test.mjs・test:bun）の両方で流す。
// macOS の bun は OS の SQLite を使い、-wal・-shm の無い WAL の db（codex を止めた後の普通の形）を readonly で開けない（0.1.111 で実測）。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { copyCodexHome } from "../src/agent-home-switch.js";
import { testTmp } from "./helpers/test-tmp.js";

const { DatabaseSync } = await import("node:sqlite");
const world = () => { const base = mkdtempSync(join(testTmp(), "cx-sqlite-")); const src = join(base, "src"); mkdirSync(join(src, "sessions"), { recursive: true }); return { base, src, dst: join(base, "dst") }; };
const files = (d: string): Record<string, string> => Object.fromEntries(readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, createHash("sha256").update(readFileSync(join(d, e.name))).digest("hex")]));
const all = (db: string, sql: string): Record<string, unknown>[] => { const d = new DatabaseSync(db); try { return d.prepare(sql).all() as Record<string, unknown>[]; } finally { d.close(); } };

test("-wal・-shm の無い WAL の db（codex を止めた後）を写せる。端末の側の file は増えも変わりもしない", async () => {
  const w = world();
  try {
    const f = join(w.src, "state_5.sqlite");
    const db = new DatabaseSync(f);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES (1),(2); PRAGMA wal_checkpoint(TRUNCATE);");
    db.close();
    for (const x of ["-wal", "-shm"]) rmSync(f + x, { force: true });
    const before = files(w.src);
    assert.deepEqual(Object.keys(before), ["state_5.sqlite"]);
    await copyCodexHome(w.src, w.dst);
    assert.deepEqual(files(w.src), before);
    assert.equal(all(join(w.dst, "state_5.sqlite"), "SELECT x FROM t").length, 2);
    assert.deepEqual(readdirSync(w.dst).filter((n) => n.startsWith(".")), [], "作りかけを残さない");
  } finally { rmSync(w.base, { recursive: true, force: true }); }
});

test("開いたままの db（-wal に中身が在る）も、-wal の分まで写る。端末の側の main・-wal は変わらない", async () => {
  const w = world();
  const db = new DatabaseSync(join(w.src, "thread_history_1.sqlite"));
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(x); INSERT INTO t VALUES (1),(2),(3);");
    const before = files(w.src);
    assert.ok("thread_history_1.sqlite-wal" in before);
    await copyCodexHome(w.src, w.dst);
    assert.deepEqual(files(w.src), before);
    assert.equal(all(join(w.dst, "thread_history_1.sqlite"), "SELECT x FROM t").length, 3);
  } finally { db.close(); rmSync(w.base, { recursive: true, force: true }); }
});

test("写した threads.rollout_path は専用の置き場を指す（端末の会話の記録に書き足さない）。端末の側の db と、外を指す行は変えない", async () => {
  const w = world();
  try {
    mkdirSync(join(w.src, "sessions/2026"), { recursive: true });
    writeFileSync(join(w.src, "sessions/2026/r1.jsonl"), "{}\n");
    const f = join(w.src, "state_5.sqlite");
    const db = new DatabaseSync(f);
    db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)");
    const put = db.prepare("INSERT INTO threads VALUES (?, ?)");
    put.run("in", join(w.src, "sessions/2026/r1.jsonl"));
    put.run("near", `${w.src}-other/sessions/r2.jsonl`);
    put.run("out", "/elsewhere/r3.jsonl");
    db.close();
    await copyCodexHome(w.src, w.dst);
    const of = (d: string) => Object.fromEntries(all(join(d, "state_5.sqlite"), "SELECT id, rollout_path p FROM threads").map((r) => [r.id, r.p]));
    assert.deepEqual(of(w.dst), { in: join(w.dst, "sessions/2026/r1.jsonl"), near: `${w.src}-other/sessions/r2.jsonl`, out: "/elsewhere/r3.jsonl" });
    assert.equal(readFileSync(join(w.dst, "sessions/2026/r1.jsonl"), "utf8"), "{}\n");
    assert.equal(of(w.src).in, join(w.src, "sessions/2026/r1.jsonl"));
  } finally { rmSync(w.base, { recursive: true, force: true }); }
});
