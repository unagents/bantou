/**
 * 改名の後の、身代わりの子の登録の記録（本物の子 process と、登録を外すと未確認の message を消す偽の broker）。
 * 改名では、新しい名前の子（S2）が新しい dir へ記録を書き、控えの dir を移し（spoolMove）、前の子（S1）が登録を外す。
 * 前の center（別の process）と子を SIGKILL した後、新しい center が、残った登録ごとに未読を引き取る。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { createProcessStandInClient, spoolMove } from "../src/stand-in.js";

const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "rename-reg-"));
const pids: number[] = [];
const kill = (pid: number, sig: NodeJS.Signals = "SIGKILL"): void => {
  try {
    process.kill(pid, sig);
  } catch {
    /* 終わっている */
  }
};
after(() => {
  for (const pid of pids) kill(pid);
  rmSync(tmpRoot, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (f: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !f() && Date.now() < end; ) await sleep(25);
  return f();
};

type Msg = { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; delivered: 0 | 1; acked: boolean };
/** 偽の broker（登録を外すと、その登録宛ての未確認の message を消す）。 */
function fakeBroker() {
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
    "/poll-messages": (b) => {
      const out = messages.filter((m) => m.to_id === b.id && m.delivered === 0 && !m.acked);
      for (const m of out) m.delivered = 1;
      return { messages: out };
    },
    "/acknowledge-messages": (b) => {
      const ids = new Set(b.message_ids as number[]);
      for (const m of messages) if (m.to_id === b.id && ids.has(m.id)) m.acked = true;
      return { ok: true };
    },
    "/get-buffered-messages": (b) => ({ messages: messages.filter((m) => m.to_id === b.id && m.delivered === 1 && !m.acked) }),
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
      res.end(JSON.stringify(h ? h(body ? (JSON.parse(body) as Record<string, unknown>) : {}) : { ok: false }));
    });
  });
  return new Promise<{ port: number; close: () => Promise<void>; peers: () => string[]; idOf: (name: string) => string; queue: (to: string, text: string) => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        close: () => {
          server.closeAllConnections();
          return new Promise((r) => server.close(() => r()));
        },
        peers: () => [...peers.keys()],
        idOf: (name) => [...peers.values()].filter((p) => p.name === name).at(-1)!.id,
        queue: (to, text) => void messages.push({ id: nm++, from_id: "s", from_name: "sender", to_id: to, text, mode: "pull", delivered: 0, acked: false }),
      }),
    ),
  );
}

const cli = join(import.meta.dirname, "../src/cli.ts");
const standIn = pathToFileURL(join(import.meta.dirname, "../src/stand-in.ts")).href;
const envOf = (port: number): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: process.env.HOME, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_DISCOVERY: "off" });

/** 前の center（別の process）。命令を 1 行ずつ受け、本物の身代わりの子を起こす・控えを移す・子を止める。 */
async function oldCenter(port: number) {
  const script = `
import { createProcessStandInClient, spoolMove } from ${JSON.stringify(standIn)};
import { createInterface } from "node:readline";
const clients = new Map(); const pids = {};
const url = "http://127.0.0.1:${port}";
createInterface({ input: process.stdin }).on("line", async (l) => {
  const [op, a, b] = JSON.parse(l);
  if (op === "connect") {
    const c = createProcessStandInClient(a, () => {}, { command: [process.execPath, "--import", "tsx", ${JSON.stringify(cli)}, "stand-in", "--name", a], env: process.env, brokerUrl: url, spoolDir: b, respoolMs: [], onSpawn: (p) => (pids[a] = p.pid) });
    c.onMessage(() => {});
    await c.connect();
    clients.set(a, c);
  } else if (op === "move") spoolMove(a, b, () => {});
  else if (op === "close") await clients.get(a).close();
  process.stdout.write(JSON.stringify({ op, pids }) + "\\n");
});
setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: envOf(port), stdio: ["pipe", "pipe", "ignore"] });
  pids.push(p.pid!);
  const replies: { op: string; pids: Record<string, number> }[] = [];
  const waiters: ((v: { op: string; pids: Record<string, number> }) => void)[] = [];
  createInterface({ input: p.stdout! }).on("line", (l) => {
    const v = JSON.parse(l) as { op: string; pids: Record<string, number> };
    for (const pid of Object.values(v.pids)) if (!pids.includes(pid)) pids.push(pid);
    const w = waiters.shift();
    if (w) w(v);
    else replies.push(v);
  });
  const run = (...cmd: string[]) =>
    new Promise<{ op: string; pids: Record<string, number> }>((r) => {
      waiters.push(r);
      p.stdin!.write(`${JSON.stringify(cmd)}\n`);
    });
  return { p, run };
}

const regs = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => /^child.*\.reg$/.test(f)) : []);
const regIds = (dir: string): string[] => regs(dir).map((f) => (JSON.parse(readFileSync(join(dir, f), "utf8")) as { id: string }).id).sort();

/** 子を止め（受けられない形）、broker に message を積み、前の center と子を SIGKILL する。 */
async function crash(center: ChildProcess, children: number[], b: Awaited<ReturnType<typeof fakeBroker>>, to: Record<string, string>) {
  for (const pid of children) kill(pid, "SIGSTOP");
  await sleep(50);
  for (const [id, text] of Object.entries(to)) b.queue(id, text);
  kill(center.pid!);
  for (const pid of children) kill(pid);
  assert.ok(await until(() => children.every((pid) => !alive(pid)) && center.exitCode === null && center.signalCode !== null, 10_000), "前の center と子が終わらない");
}
/** 新しい center（何もしない子で起こす。前の子の登録の引き取りを見る）。 */
async function newCenter(name: string, dir: string, port: number) {
  const got: string[] = [];
  const fake = [process.execPath, "-e", "process.stdout.write(JSON.stringify({ready:true})+'\\n');process.stdin.resume();process.stdin.on('end',()=>process.exit(0))", "--"];
  const c = createProcessStandInClient(name, () => {}, { command: fake, env: envOf(port), brokerUrl: `http://127.0.0.1:${port}`, spoolDir: dir, respoolMs: [100] });
  c.onMessage((m) => void got.push(m.text));
  await c.connect();
  await sleep(400);
  await c.close();
  return got;
}

test("改名（新しい子の登録 → 控えを移す → 前の子の bye）の後、残る記録は新しい子の登録だけ。落ちた後、新しい子宛てが 1 回渡る", { timeout: 60_000 }, async () => {
  const b = await fakeBroker();
  try {
    const root = mkdtempSync(join(tmpRoot, "t1-"));
    const [da, db] = [join(root, "a"), join(root, "b")];
    const { p, run } = await oldCenter(b.port);
    await run("connect", "a-cap", da);
    const { pids: cp } = await run("connect", "b-cap", db);
    await run("move", da, db);
    await run("close", "a-cap");
    const s2 = b.idOf("b-cap");
    assert.deepEqual(regIds(db), [s2], "改名の後の記録が新しい子の登録でない");
    await crash(p, [cp["b-cap"]!], b, { [s2]: "m-s2" });
    assert.deepEqual(await newCenter("b-cap", db, b.port), ["m-s2"]);
    assert.deepEqual(regs(db), [], "古い登録の記録が残った");
    assert.deepEqual(b.peers(), [], "登録が残った");
  } finally {
    await b.close();
  }
});

test("眠っている claude の改名（控えを移す → 新しい子の登録 → 前の子の bye）でも同じ", { timeout: 60_000 }, async () => {
  const b = await fakeBroker();
  try {
    const root = mkdtempSync(join(tmpRoot, "t2-"));
    const [da, db] = [join(root, "a"), join(root, "b")];
    const { p, run } = await oldCenter(b.port);
    await run("connect", "a-cap", da);
    await run("move", da, db);
    const { pids: cp } = await run("connect", "b-cap", db);
    await run("close", "a-cap");
    const s2 = b.idOf("b-cap");
    assert.deepEqual(regIds(db), [s2]);
    await crash(p, [cp["b-cap"]!], b, { [s2]: "m-s2" });
    assert.deepEqual(await newCenter("b-cap", db, b.port), ["m-s2"]);
    assert.deepEqual(regs(db), []);
    assert.deepEqual(b.peers(), []);
  } finally {
    await b.close();
  }
});

test("改名の途中（新しい子の登録の後、前の子の bye の前）に center が落ちる → 両方の登録の未読が 1 回ずつ渡る", { timeout: 60_000 }, async () => {
  const b = await fakeBroker();
  try {
    const root = mkdtempSync(join(tmpRoot, "t3-"));
    const [da, db] = [join(root, "a"), join(root, "b")];
    const { p, run } = await oldCenter(b.port);
    await run("connect", "a-cap", da);
    await run("connect", "b-cap", db);
    const { pids: cp } = await run("move", da, db);
    const [s1, s2] = [b.idOf("a-cap"), b.idOf("b-cap")];
    await crash(p, [cp["a-cap"]!, cp["b-cap"]!], b, { [s1]: "m-s1", [s2]: "m-s2" });
    assert.deepEqual((await newCenter("b-cap", db, b.port)).sort(), ["m-s1", "m-s2"]);
    assert.deepEqual(regs(db), []);
    assert.deepEqual(b.peers(), []);
  } finally {
    await b.close();
  }
});

test("A → B → A と続けて改名する → 残る記録は最後の子の登録だけ。落ちた後 1 回渡る", { timeout: 60_000 }, async () => {
  const b = await fakeBroker();
  try {
    const root = mkdtempSync(join(tmpRoot, "t4-"));
    const [da, db] = [join(root, "a"), join(root, "b")];
    const { p, run } = await oldCenter(b.port);
    await run("connect", "a-cap", da);
    await run("connect", "b-cap", db);
    await run("move", da, db);
    await run("close", "a-cap");
    await run("connect", "a-cap", da);
    await run("move", db, da);
    const { pids: cp } = await run("close", "b-cap");
    const s3 = b.idOf("a-cap");
    assert.deepEqual(regIds(da), [s3]);
    assert.deepEqual(regs(db), []);
    await crash(p, [cp["a-cap"]!], b, { [s3]: "m-s3" });
    assert.deepEqual(await newCenter("a-cap", da, b.port), ["m-s3"]);
    assert.deepEqual(regs(da), []);
    assert.deepEqual(b.peers(), []);
  } finally {
    await b.close();
  }
});

test("spoolMove: 移す先に同じ鍵の控えと exit.log が在る → 控えは 1 件、exit.log は両方の行が残る", () => {
  const root = mkdtempSync(join(tmpRoot, "t5-"));
  const [da, db] = [join(root, "a"), join(root, "b")];
  const k = `k-${"0".repeat(32)}.json`;
  for (const d of [da, db]) mkdirSync(d);
  const body = JSON.stringify({ id: 1, key: "k", message: { from_id: "s", from_name: "sender", text: "x", mode: "pull", meta: null } });
  writeFileSync(join(da, k), body);
  writeFileSync(join(db, k), body);
  writeFileSync(join(da, "exit.log"), "from-a\n");
  writeFileSync(join(db, "exit.log"), "from-b\n");
  spoolMove(da, db, () => {});
  assert.equal(existsSync(da), false);
  assert.deepEqual(readdirSync(db).sort(), ["exit.log", k]);
  assert.equal(readFileSync(join(db, k), "utf8"), body);
  const log = readFileSync(join(db, "exit.log"), "utf8");
  assert.ok(log.includes("from-a") && log.includes("from-b"), `exit.log: ${log}`);
});
