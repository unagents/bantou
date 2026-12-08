/**
 * 前の center の身代わりの子の見分け（pid の使い回し）。起動の時刻を読む所を差し替え、/proc が在る時と無い時（macOS の ps）の両方の道を見る。
 * 見分けられない時は、待った後に、登録は外さず、未読の引き取りだけを行う（鍵の file 名で 1 件）。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { adoptOrphanChild, procStart, setProcStartReader, spoolWrite } from "../src/stand-in.js";

// 組ごとに別の dir（.gitignore 済みの .test-tmp の下）。同じ checkout で並べて流しても、互いの dir を消さない
const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "pid-"));
const procs: ChildProcess[] = [];
afterEach(() => setProcStartReader());
after(() => {
  for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
  rmSync(tmpRoot, { recursive: true, force: true });
});

function fakeBroker() {
  const peers = new Set<string>();
  let messages: { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; delivered: 0 | 1 }[] = [];
  let np = 1;
  const routes: Record<string, (b: Record<string, unknown>) => unknown> = {
    "/poll-messages": (b) => {
      const out = messages.filter((m) => m.to_id === b.id && m.delivered === 0);
      for (const m of out) m.delivered = 1;
      return { messages: out };
    },
    "/get-buffered-messages": (b) => ({ messages: messages.filter((m) => m.to_id === b.id && m.delivered === 1) }),
    "/unregister": (b) => {
      peers.delete(String(b.id));
      messages = messages.filter((m) => m.to_id !== b.id);
      return { ok: true };
    },
  };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") return void res.end(JSON.stringify({ status: "ok", id: "fake" }));
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const h = routes[req.url ?? ""];
      res.end(JSON.stringify(h ? h(body ? JSON.parse(body) : {}) : { ok: false }));
    });
  });
  return new Promise<{ port: number; close: () => Promise<void>; has: (id: string) => boolean; register: (text: string) => string }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        close: () => new Promise((r) => server.close(() => r())),
        has: (id) => peers.has(id),
        register: (text) => {
          const id = `p${np++}`;
          peers.add(id);
          messages.push({ id: np * 10, from_id: "s", from_name: "sender", to_id: id, text, mode: "pull", delivered: 0 });
          return id;
        },
      }),
    ),
  );
}
const envOf = (port: number): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_DISCOVERY: "off" });
/** 記録の pid を持つ、生きている process（前の子か、pid を使い回した別の process の代わり）。 */
function live(): ChildProcess {
  const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  procs.push(c);
  return c;
}
const texts = (spool: string): string[] =>
  readdirSync(spool)
    .filter((f) => f.endsWith(".json"))
    .map((f) => (JSON.parse(readFileSync(join(spool, f), "utf8")) as { message: { text: string } }).message.text);

async function run(name: string, recorded: string | undefined, now: (pid: number) => string | undefined) {
  const b = await fakeBroker();
  const spool = join(mkdtempSync(join(tmpRoot, `${name}-`)), "spool");
  mkdirSync(spool, { recursive: true });
  const c = live();
  const id = b.register(`m-${name}`);
  writeFileSync(join(spool, "child.reg"), JSON.stringify({ id, pid: c.pid, startedAt: Date.now(), ...(recorded ? { procStart: recorded } : {}) }), { mode: 0o600 });
  setProcStartReader(now);
  const logs: string[] = [];
  const t0 = Date.now();
  const r = await adoptOrphanChild(spool, { env: envOf(b.port), brokerUrl: `http://127.0.0.1:${b.port}`, log: (l) => void logs.push(l), waitMs: 400 });
  const ms = Date.now() - t0;
  setProcStartReader();
  const out = { r, ms, registered: b.has(id), texts: texts(spool), recordLeft: readdirSync(spool).includes("child.reg"), logs, spool, id };
  c.kill("SIGKILL");
  await b.close();
  return out;
}

test("pid の見分け（/proc の道）: 起動の時刻が同じ → 生きている。登録を外さず、未読も取らない", { timeout: 20_000 }, async () => {
  const o = await run("proc-same", "12345", () => "12345");
  assert.equal(o.r, "alive");
  assert.equal(o.registered, true);
  assert.deepEqual(o.texts, []);
});

test("pid の見分け（/proc の道）: 起動の時刻が違う（使い回し）→ 待たずに引き取り、登録を外す", { timeout: 20_000 }, async () => {
  const o = await run("proc-reused", "12345", () => "99999");
  assert.equal(o.r, "reclaimed");
  assert.ok(o.ms < 400, `待った: ${o.ms}ms`);
  assert.equal(o.registered, false);
  assert.deepEqual(o.texts, ["m-proc-reused"]);
  assert.equal(o.recordLeft, false);
});

test("pid の見分け（macOS の ps の道）: lstart が違う（使い回し）→ 引き取り、登録を外す", { timeout: 20_000 }, async () => {
  const o = await run("ps-reused", "ps:Tue Dec  8 10:00:00 2026", () => "ps:Tue Dec  8 11:30:00 2026");
  assert.equal(o.r, "reclaimed");
  assert.equal(o.registered, false);
  assert.deepEqual(o.texts, ["m-ps-reused"]);
});

test("pid の見分け（macOS の ps の道）: lstart が同じ → 生きている。登録を外さない", { timeout: 20_000 }, async () => {
  const o = await run("ps-same", "ps:Tue Dec  8 10:00:00 2026", () => "ps:Tue Dec  8 10:00:00 2026");
  assert.equal(o.r, "alive");
  assert.equal(o.registered, true);
  assert.deepEqual(o.texts, []);
});

for (const [name, recorded, now] of [
  ["unknown-now", "ps:Tue Dec  8 10:00:00 2026", () => undefined],
  ["unknown-rec", undefined, () => "ps:Tue Dec  8 10:00:00 2026"],
] as const)
  test(`pid の見分け: 見分けられない（${name}）→ 上限まで待ち、登録は外さず、未読だけ引き取る。生きている子が同じ物を書いても 1 件`, { timeout: 20_000 }, async () => {
    const o = await run(name, recorded, now);
    assert.equal(o.r, "alive");
    assert.ok(o.ms >= 400, `待たなかった: ${o.ms}ms`);
    assert.equal(o.registered, true, "登録を外した");
    assert.deepEqual(o.texts, [`m-${name}`]);
    assert.equal(o.recordLeft, true);
    // 生きている子が、同じ message（同じ id・中身）を終わり際に控えに書いても 1 件
    const f = readdirSync(o.spool).find((x) => x.endsWith(".json"))!;
    const same = JSON.parse(readFileSync(join(o.spool, f), "utf8")) as { id: number; message: unknown };
    assert.equal(spoolWrite(o.spool, same.id, same.message, () => {}), true);
    assert.deepEqual(texts(o.spool), [`m-${name}`]);
    assert.ok(!o.logs.some((l) => l.includes(`m-${name}`)), "本文を log に出さない");
  });

test("pid の見分け: 元の読み方は、生きている自分の起動の時刻を読め、2 度読んで同じ", () => {
  const a = procStart(process.pid);
  assert.ok(a, "起動の時刻を読めない");
  assert.equal(procStart(process.pid), a);
});
