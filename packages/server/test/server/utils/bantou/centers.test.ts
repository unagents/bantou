import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CENTERS_FILE, createCenterAsker, describeCenter, loadCenterBook } from "../../../../server/utils/bantou/centers";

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
    // 書き込み（tmp → rename）が終わってから dir を消す
    await book.flush();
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

test("asker: 1 回聞いた center には、繋がる（reached）か覚えが変わる（changed）まで聞き直さない。center ごとに別。送れなくても投げない", async () => {
  const sent: string[] = [];
  const logs: string[] = [];
  let fail = false;
  const a = createCenterAsker({ send: async (to) => (fail ? Promise.reject(new Error("no peer")) : void sent.push(to)), log: (m) => logs.push(m) });
  a.ask("c1", "起動時");
  a.ask("c1", "候補の全部に繋げない");
  a.ask("c2", "起動時");
  assert.deepEqual(sent, ["c1", "c2"]);
  a.reached("c1");
  a.ask("c1", "候補の全部に繋げない");
  a.ask("c1", "候補の全部に繋げない");
  assert.deepEqual(sent, ["c1", "c2", "c1"]);
  a.changed("c1");
  a.ask("c1", "候補の全部に繋げない");
  assert.equal(sent.length, 4);
  fail = true;
  a.changed("c1");
  a.ask("c1", "候補の全部に繋げない");
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 4);
  assert.ok(logs.some((l) => l.includes("center-info を聞けない") && l.includes("no peer")));
  a.ask("c1", "候補の全部に繋げない");
  assert.equal(sent.length, 4, "送れなかった時も、繋がるか覚えが変わるまで聞き直さない");
});

test("asker: 覚えの置き換わり（changed）を、その center を watch している物にだけ知らせる。外した後は呼ばない", () => {
  const a = createCenterAsker({ send: async () => {}, log: () => {} });
  const calls: string[] = [];
  const off1 = a.watch("c1", () => void calls.push("c1-a"));
  a.watch("c1", () => {
    throw new Error("x");
  });
  a.watch("c2", () => void calls.push("c2"));
  a.changed("c1");
  assert.deepEqual(calls, ["c1-a"]);
  off1();
  a.changed("c1");
  a.changed("c2");
  assert.deepEqual(calls, ["c1-a", "c2"]);
});

test("往復の通数: 聞き直し → 答え（覚えが変わる）→ 次に届かない時はもう 1 回聞く → 同じ中身の答えなら、以後は聞き直さない", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-centers-test-"));
  try {
    const book = await loadCenterBook(ws);
    book.set("center-1", A);
    // center の側: 聞かれたら、今の居場所を答える（center の remotes・server-link の往復は packages/center/test/remotes.test.ts が実物で確かめる）
    let now = B;
    let asks = 0;
    let answers = 0;
    const asker = createCenterAsker({
      send: async (to) => {
        asks++;
        answers++;
        if (book.set(to, now)) asker.changed(to);
      },
      log: () => {},
    });
    asker.ask("center-1", "起動時");
    assert.deepEqual([asks, answers], [1, 1]);
    assert.deepEqual(book.get("center-1"), B, "答えで覚えが置き換わった");
    // 新しい候補にも届かない → 覚えが変わったので 1 回聞ける
    asker.ask("center-1", "候補の全部に繋げない");
    assert.deepEqual([asks, answers], [2, 2]);
    // 答えは同じ中身 → 以後、届かないままでも聞き直さない（5 秒ごとの繋ぎ直しで message が増えない）
    for (let i = 0; i < 10; i++) asker.ask("center-1", "候補の全部に繋げない");
    assert.deepEqual([asks, answers], [2, 2]);
    // center の address が変わって知らせが来た → また 1 回だけ聞ける
    now = A;
    if (book.set("center-1", A)) asker.changed("center-1");
    asker.ask("center-1", "候補の全部に繋げない");
    asker.ask("center-1", "候補の全部に繋げない");
    assert.equal(asks, 3);
    await book.flush();
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
