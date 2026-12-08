import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { adoptAwakeSpools, createProcessStandInClient, spoolWrite, standInSpoolDir } from "../src/stand-in.js";
import { createNoticeStore } from "../src/notice-store.js";

// 組ごとに別の dir（.gitignore 済みの .test-tmp の下）。同じ checkout で並べて流しても、互いの dir を消さない
const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "spool-late-"));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** ready を出して stdin が閉じるまで居る偽の子。 */
const fakeChild = [process.execPath, "-e", "process.stdout.write(JSON.stringify({ready:true})+'\\n');process.stdin.resume();process.stdin.on('end',()=>process.exit(0))", "--"];

test("控え: 新しい子の ready の後に前の子が書いた分も、身代わりが動いている間に受ける", { timeout: 20_000 }, async () => {
  const spool = join(mkdtempSync(join(tmpRoot, "a-")), "spool");
  const got: string[] = [];
  const c = createProcessStandInClient("alpha-cap", () => {}, { command: fakeChild, env: { PATH: process.env.PATH }, spoolDir: spool, respoolMs: [100, 300] });
  c.onMessage((m) => void got.push(m.text));
  await c.connect();
  // 前の子（終わり際）が ready の後に書いた
  spoolWrite(spool, 7, { from_id: "x", from_name: "s", text: "late", mode: "pull", meta: null }, () => {});
  for (const end = Date.now() + 3000; got.length === 0 && Date.now() < end; ) await sleep(50);
  await c.close();
  assert.deepEqual(got, ["late"]);
  assert.deepEqual(readdirSync(spool).filter((n) => n.endsWith(".json")), []);
});

test("控え: center の起動の時、起きている claude の session の控えを預かりへ移す（身代わりの session と眠っている session は移さない）", () => {
  const dir = mkdtempSync(join(tmpRoot, "b-"));
  const root = join(dir, "stand-in-spool");
  const store = createNoticeStore(join(dir, "store"), () => {});
  const peer = (n: string) => `${n}-cap`;
  for (const n of ["awake", "sleepy", "codex"]) spoolWrite(standInSpoolDir(root, peer(n)), 1, { from_id: "x", from_name: "s", text: `hi ${n}`, mode: "pull", meta: null }, () => {});
  store.save("awake", [{ text: "older", status: "held" }]);
  adoptAwakeSpools({
    root,
    sessions: [
      { name: "awake", sleeping: false, standIn: false },
      { name: "sleepy", sleeping: true, standIn: false },
      { name: "codex", sleeping: false, standIn: true },
    ],
    peerName: peer,
    store,
    format: (m) => `[f ${m.from_name}] ${m.text}`,
    log: () => {},
  });
  const all = Object.fromEntries(store.loadAll().map((r) => [r.session, r.records.map((x) => x.text)]));
  assert.deepEqual(all, { awake: ["older", "[f s] hi awake"] });
  assert.deepEqual(readdirSync(standInSpoolDir(root, peer("awake"))).filter((n) => n.endsWith(".json")), []);
  assert.equal(readdirSync(standInSpoolDir(root, peer("sleepy"))).length, 1);
  assert.equal(readdirSync(standInSpoolDir(root, peer("codex"))).length, 1);
});
