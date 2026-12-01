import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CENTERS_FILE, describeCenter, loadCenterBook } from "../../../../server/utils/bantou/centers";

const A = { hosts: ["192.168.1.200", "100.64.0.9"], port: 7910, token: "derived-a" };
const B = { hosts: ["10.0.0.5"], port: 7911, token: "derived-b" };

test("centers: center の名前ごとに最新の 1 個を覚える。同じ中身は置き換えない（false）、違えば置き換える（true）。forget で消す", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-centers-test-"));
  try {
    const book = await loadCenterBook(ws);
    assert.equal(book.get("center-1"), undefined);
    assert.deepEqual(book.names(), []);
    assert.equal(book.set("center-1", A), true);
    assert.equal(book.set("center-1", { ...A, hosts: [...A.hosts] }), false);
    assert.equal(book.set("center-1", { ...A, hosts: ["100.64.0.9", "192.168.1.200"] }), true, "並びが変わっても置き換える");
    assert.equal(book.set("center-2", B), true);
    assert.deepEqual(book.get("center-2"), B);
    assert.deepEqual(book.names(), ["center-1", "center-2"]);
    assert.equal(book.forget("center-2"), true);
    assert.equal(book.forget("center-2"), false);
    assert.equal(book.get("center-2"), undefined);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("centers: 再起動をまたぐ（<workspace>/centers.json、0600）。壊れた file・壊れた項目は読み飛ばして空から始める", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-centers-test-"));
  try {
    const book = await loadCenterBook(ws);
    book.set("center-1", A);
    book.set("center-2", B);
    book.forget("center-2");
    await book.flush();
    assert.equal((await stat(join(ws, CENTERS_FILE))).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(join(ws, CENTERS_FILE), "utf8")), { centers: { "center-1": A } });
    const again = await loadCenterBook(ws);
    assert.deepEqual(again.get("center-1"), A);
    assert.deepEqual(again.names(), ["center-1"]);

    await writeFile(join(ws, CENTERS_FILE), JSON.stringify({ centers: { ok: B, bad1: { hosts: [], port: 1, token: "t" }, bad2: "x", bad3: { ...B, port: 0 } } }));
    const partial = await loadCenterBook(ws);
    assert.deepEqual(partial.names(), ["ok"]);

    const logs: string[] = [];
    await writeFile(join(ws, CENTERS_FILE), "{broken");
    const empty = await loadCenterBook(ws, (m) => logs.push(m));
    assert.deepEqual(empty.names(), []);
    assert.equal(logs.length, 1);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("centers: log 用の文字列に token は出さない", () => {
  assert.equal(describeCenter(A), "hosts=[192.168.1.200, 100.64.0.9] port=7910");
  assert.ok(!describeCenter(A).includes("derived-a"));
});
