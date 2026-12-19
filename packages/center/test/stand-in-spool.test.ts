import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { spoolDrop, spoolMove, spoolRead, spoolWrite } from "../src/stand-in.js";

// 組ごとに別の dir（.gitignore 済みの .test-tmp の下）。同じ checkout で並べて流しても、互いの dir を消さない
const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "spool-"));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 外すと、その id 宛ての未確認の message（未受信）を消す偽の broker。 */
function fakeBroker(): Promise<{ port: number; close: () => Promise<void>; hasPeer: (n: string) => boolean }> {
  type Msg = { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; delivered: 0 | 1 };
  const peers = new Map<string, { id: string; name: string }>();
  let messages: Msg[] = [];
  let np = 1;
  let nm = 1;
  const routes: Record<string, (b: Record<string, unknown>) => unknown> = {
    "/register": (b) => {
      const id = `p${np++}`;
      peers.set(id, { id, name: String(b.name ?? "") });
      return { id };
    },
    "/heartbeat": (b) => (peers.has(String(b.id)) ? { ok: true } : { ok: false, error: "unknown peer" }),
    "/list-peers": () => [...peers.values()],
    "/send-message": (b) => {
      const to = [...peers.values()].filter((p) => p.name === b.to);
      if (to.length < 1) return { ok: false, error: "not found" };
      messages.push({ id: nm++, from_id: "s", from_name: "sender", to_id: to[to.length - 1].id, text: String(b.text), mode: "pull", delivered: 0 });
      return { ok: true };
    },
    "/poll-messages": (b) => {
      const out = messages.filter((m) => m.to_id === b.id && m.delivered === 0);
      for (const m of out) m.delivered = 1;
      return { messages: out };
    },
    "/acknowledge-messages": (b) => {
      const ids = new Set(b.message_ids as number[]);
      messages = messages.filter((m) => !(m.to_id === b.id && ids.has(m.id)));
      return { ok: true };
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
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        close: () => new Promise((r) => server.close(() => r())),
        hasPeer: (n) => [...peers.values()].some((p) => p.name === n),
      }),
    ),
  );
}

async function rig() {
  const broker = await fakeBroker();
  const dir = mkdtempSync(join(tmpRoot, "r-"));
  const spool = join(dir, "spool");
  const store = join(dir, "store");
  writeFileSync(store, "");
  const procs: ChildProcess[] = [];
  const parent = async (mode = ""): Promise<ChildProcess> => {
    const p = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "helpers/stand-in-parent.ts")], {
      env: { PATH: process.env.PATH, HOME: dir, AGENT_MESSENGER_PORT: String(broker.port), STORE: store, SPOOL: spool, MODE: mode },
      stdio: ["ignore", "pipe", "pipe"],
    });
    procs.push(p);
    p.stderr!.resume();
    await new Promise<void>((res, rej) => {
      createInterface({ input: p.stdout! }).on("line", (l) => l === "up" && res());
      p.once("exit", () => rej(new Error("parent exited")));
    });
    return p;
  };
  const send = async (text: string) => {
    const r = (await (await fetch(`http://127.0.0.1:${broker.port}/send-message`, { method: "POST", body: JSON.stringify({ to: "alpha-cap", text }) })).json()) as { ok: boolean };
    assert.equal(r.ok, true);
  };
  const lines = () => readFileSync(store, "utf8").split("\n").filter(Boolean);
  /** 条件が満ちるまで待つ（上限あり）。 */
  const until = async (f: () => boolean, ms = 15_000) => {
    for (const end = Date.now() + ms; !f() && Date.now() < end; ) await sleep(50);
  };
  const kill = async (p: ChildProcess) => {
    p.kill("SIGKILL");
    if (p.exitCode === null && p.signalCode === null) await new Promise((r) => p.once("exit", r));
    // 子は stdin が閉じて、残りを受け取り切り、控えに残して登録を外す
    await until(() => !broker.hasPeer("alpha-cap"));
  };
  const spoolFiles = () => (existsSync(spool) ? readdirSync(spool).filter((n) => n.endsWith(".json")) : []);
  const done = async () => {
    for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    await until(() => !broker.hasPeer("alpha-cap"), 5000);
    await broker.close();
    // 止めた子がまだ書いている間は ENOTEMPTY になる回がある。少し待って繰り返す
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  return { parent, send, lines, until, kill, spoolFiles, done, spool };
}

test("控え 1: 子が受ける前に親を SIGKILL しても、次の親がちょうど 1 回受ける", { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const p = await r.parent();
    await r.send("m1");
    await r.kill(p);
    await r.parent();
    await r.until(() => r.lines().length >= 1);
    await sleep(300);
    assert.deepEqual(r.lines(), ["m1"]);
  } finally {
    await r.done();
  }
});

test("控え 2: 子が stdout に書いた後、親が残す前に SIGKILL しても、次の親が 1 回受ける", { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const p = await r.parent("hang");
    await r.send("m1");
    await r.until(() => r.spoolFiles().length === 1);
    await sleep(200);
    await r.kill(p);
    assert.deepEqual(r.lines(), []);
    await r.parent();
    await r.until(() => r.lines().length >= 1);
    await sleep(300);
    assert.deepEqual(r.lines(), ["m1"]);
    assert.deepEqual(r.spoolFiles(), []);
  } finally {
    await r.done();
  }
});

test("控え 3: 親が残した後、控えを消す前に SIGKILL → 次の親でも失われない（重複は残る穴: 下を参照）", { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const p = await r.parent("hang-after");
    await r.send("m1");
    await r.until(() => r.lines().length === 1);
    await r.kill(p);
    await r.parent();
    await r.until(() => r.spoolFiles().length === 0);
    await sleep(300);
    // center の預かりは message の id を持たないので、ここで重複を除けない（m1 が 2 回になりうる）。失われない事だけを確かめる
    assert.ok(r.lines().every((l) => l === "m1") && r.lines().length >= 1);
  } finally {
    await r.done();
  }
});

test("控え 4: 続けて 20 件を送る途中で親を SIGKILL しても、全部が順番どおりに届く", { timeout: 90_000 }, async () => {
  const r = await rig();
  try {
    const p = await r.parent();
    const want = Array.from({ length: 20 }, (_, i) => `m${i + 1}`);
    // 10 件目を送った直後に親を落とす（子は受けている途中）。新しい親が起きてから残りを送る
    for (const t of want.slice(0, 10)) await r.send(t);
    await r.kill(p);
    await r.parent();
    for (const t of want.slice(10)) await r.send(t);
    await r.until(() => new Set(r.lines()).size >= 20, 30_000);
    await sleep(300);
    const first = [...new Set(r.lines())];
    assert.deepEqual(first, want);
    assert.equal(r.lines().length, 20, `重複: ${r.lines().length - 20}`);
  } finally {
    await r.done();
  }
});

test("控え 5: 親の普通の終了（SIGTERM）で、受けた分は親が受け、控えの file は残らない", { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const p = await r.parent();
    await r.send("m1");
    await r.send("m2");
    p.kill("SIGTERM");
    await new Promise((res) => p.once("exit", res));
    assert.deepEqual(r.lines(), ["m1", "m2"]);
    assert.deepEqual(r.spoolFiles(), []);
  } finally {
    await r.done();
  }
});

test("控え 6: 改名で控えを新しい名前へ移し、session を消すと控えも消す", () => {
  const dir = mkdtempSync(join(tmpRoot, "mv-"));
  try {
    const a = join(dir, "a");
    const b = join(dir, "b");
    assert.equal(spoolWrite(a, 7, { from_name: "s", text: "x" }, () => {}), true);
    spoolMove(a, b, () => {});
    assert.equal(existsSync(a), false);
    assert.deepEqual(spoolRead(b, () => {}).map((m) => m.id), [7]);
    spoolDrop(b);
    assert.equal(existsSync(b), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("控え 7: 壊れた file・書けない dir で落ちず、log に 1 行（本文は出さない）", () => {
  const dir = mkdtempSync(join(tmpRoot, "bad-"));
  try {
    mkdirSync(join(dir, "s"));
    writeFileSync(join(dir, "s", "0000000000000003.json"), "{broken");
    const logs: string[] = [];
    assert.deepEqual(spoolRead(join(dir, "s"), (l) => logs.push(l)), []);
    assert.equal(logs.length, 1);
    const ro = join(dir, "ro");
    mkdirSync(ro);
    chmodSync(ro, 0o500);
    const errs: string[] = [];
    assert.equal(spoolWrite(ro, 1, { text: "SECRET-BODY" }, (l) => errs.push(l)), false);
    assert.equal(errs.length, 1);
    assert.ok(!errs[0].includes("SECRET-BODY"));
    chmodSync(ro, 0o700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
