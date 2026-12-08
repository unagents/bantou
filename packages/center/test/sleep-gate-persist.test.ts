// 眠っている session 宛ての message は、起こす前に file に残す（起こしている途中の強制終了で消えない）
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSleepGate } from "../src/sleep-gate.js";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkClient, LinkInbound } from "../src/server-link.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-sgp-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

function fakeClient() {
  let handler: ((m: LinkInbound) => void | Promise<void>) | null = null;
  const c: LinkClient = {
    connect: async () => {},
    close: async () => {},
    send: async () => ({}),
    onMessage: (h) => ((handler = h), () => {}),
    peer: { id: "p" },
  };
  return { c, push: (m: LinkInbound) => handler?.(m) };
}

function rig(dir: string, o: { wake?: () => Promise<unknown>; persistent?: boolean; sleeping?: boolean } = {}) {
  const clients: ReturnType<typeof fakeClient>[] = [];
  const woken: string[] = [];
  const delivered: string[] = [];
  const awake: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const f = fakeClient();
      clients.push(f);
      return f.c;
    },
    wake: (n) => (woken.push(n), o.wake ? o.wake() : Promise.resolve()),
    deliver: async (_n, text) => (delivered.push(text), { ok: true }),
    deliverAwake: (n, m) => void awake.push(`${n}:${m.text}`),
    isSleeping: () => o.sleeping ?? true,
    peerName: (n) => `${n}-cap`,
    store: createNoticeStore(dir, () => {}),
    sessionNames: () => ["s1", "s2"],
    log: () => {},
    deliverIntervalMs: 5,
  });
  return { gate, clients, woken, delivered, awake };
}
const msg = (text: string): LinkInbound => ({ from_name: "peer", text });
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);

test("claude: 起こしている途中（wake が済む前）に file に残る（0600）。center が落ちた後、起動で起こして 1 回だけ渡し、file を消す", async () => {
  const dir = join(work, "a");
  const r1 = rig(dir, { wake: () => new Promise(() => {}) }); // 起こしが終わらない = center が SIGKILL される
  await r1.gate.sync("s1", true);
  r1.clients[0].push(msg("hello"));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(r1.woken.length, 1);
  assert.equal(files(dir).length, 1);
  assert.equal(statSync(join(dir, files(dir)[0])).mode & 0o777, 0o600);
  assert.ok(readFileSync(join(dir, files(dir)[0]), "utf8").includes("hello"));
  assert.equal(r1.delivered.length, 0);
  // 強制終了 → 起動し直し
  const r2 = rig(dir);
  await r2.gate.restoreStored();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(r2.woken.length, 1);
  assert.equal(r2.delivered.length, 1);
  assert.ok(r2.delivered[0].includes("hello"));
  assert.equal(files(dir).length, 0);
  // もう 1 度起動しても渡らない
  const r3 = rig(dir);
  await r3.gate.restoreStored();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(r3.delivered.length, 0);
  assert.equal(r3.woken.length, 0);
});

test("claude: 止まらない普段の動き（起こして 1 回渡す）は変わらず、渡した後に file は残らない", async () => {
  const dir = join(work, "b");
  const r = rig(dir);
  await r.gate.sync("s1", true);
  r.clients[0].push(msg("one"));
  await new Promise((x) => setTimeout(x, 50));
  assert.equal(r.woken.length, 1);
  assert.deepEqual(r.delivered.length, 1);
  assert.equal(files(dir).length, 0);
});

test("claude: 改名に付いて行き、削除で消える。無い session の file は渡さずに消す", async () => {
  const dir = join(work, "c");
  const r = rig(dir, { wake: () => new Promise(() => {}) });
  await r.gate.sync("s1", true);
  r.clients[0].push(msg("moved"));
  await new Promise((x) => setTimeout(x, 20));
  await r.gate.drop("s1", "s2");
  assert.equal(files(dir).length, 1);
  assert.ok(JSON.parse(readFileSync(join(dir, files(dir)[0]), "utf8")).session === "s2");
  await r.gate.drop("s2");
  assert.equal(files(dir).length, 0);
  // 無い session
  const r2 = rig(dir, { wake: () => new Promise(() => {}) });
  const store = createNoticeStore(dir, () => {});
  store.save("gone", [{ text: "x", status: "held" }]);
  await r2.gate.restoreStored();
  assert.equal(files(dir).length, 0);
  assert.equal(r2.woken.length, 0);
});

test("codex（persistent）: 眠っている session 宛ては、起こす前に知らせの預かり（deliverAwake）へ渡る", async () => {
  const dir = join(work, "d");
  const r = rig(dir, { wake: () => new Promise(() => {}) });
  await r.gate.sync("s1", true, { persistent: true });
  r.clients[0].push(msg("hi"));
  await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual(r.awake, ["s1:hi"]); // wake はまだ終わっていない
  assert.equal(r.woken.length, 1);
});
