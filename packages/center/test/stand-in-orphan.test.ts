/**
 * 前の center の身代わりの子の登録を、新しい center が引き取る（center が SIGKILL され、子も控えに書けず・登録も外せずに終わった形）。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { createProcessStandInClient, spoolWrite } from "../src/stand-in.js";

// 組ごとに別の dir（.gitignore 済みの .test-tmp の下）。同じ checkout で並べて流しても、互いの dir を消さない
const tmpBase = join(import.meta.dirname, "..", ".test-tmp");
mkdirSync(tmpBase, { recursive: true });
const tmpRoot = mkdtempSync(join(tmpBase, "orphan-"));
const procs: ChildProcess[] = [];
after(() => {
  for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
  rmSync(tmpRoot, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fakeChild = [process.execPath, "-e", "process.stdout.write(JSON.stringify({ready:true})+'\\n');process.stdin.resume();process.stdin.on('end',()=>process.exit(0))", "--"];
const envOf = (port: number): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_DISCOVERY: "off" });

/** 登録の時に、その登録宛ての message を 1 件積む偽の broker（外すと未読を消す）。 */
function fakeBroker() {
  type Msg = { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; delivered: 0 | 1 };
  const peers = new Map<string, { id: string; name: string }>();
  let messages: Msg[] = [];
  let np = 1;
  let nm = 1;
  const routes: Record<string, (b: Record<string, unknown>) => unknown> = {
    "/register": (b) => {
      const id = `p${np++}`;
      peers.set(id, { id, name: String(b.name ?? "") });
      messages.push({ id: nm++, from_id: "s", from_name: "sender", to_id: id, text: `m-${id}`, mode: "pull", delivered: 0 });
      return { id };
    },
    "/list-peers": () => [...peers.values()],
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
  return new Promise<{ port: number; close: () => Promise<void>; has: (id: string) => boolean; register: () => string }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        close: () => new Promise((r) => server.close(() => r())),
        has: (id) => peers.has(id),
        register: () => String((routes["/register"]!({ name: "alpha-cap" }) as { id: string }).id),
      }),
    ),
  );
}

const procStart = (pid: number): string | undefined => {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, "utf8");
    return s.slice(s.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
};
/** 前の子の代わり（argv に stand-in を持つ、何もしない process）。 */
function oldChild(): ChildProcess {
  const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", "stand-in"], { stdio: "ignore" });
  procs.push(c);
  return c;
}
/** 止めたまま殺す（控えに書けず、登録も外せない形）。 */
async function stopThenKill(c: ChildProcess): Promise<void> {
  c.kill("SIGSTOP");
  await sleep(50);
  const gone = new Promise((r) => c.once("exit", r));
  c.kill("SIGKILL");
  await gone;
}

async function newCenter(spool: string, port: number) {
  const got: string[] = [];
  const c = createProcessStandInClient("alpha-cap", () => {}, { command: fakeChild, env: envOf(port), brokerUrl: `http://127.0.0.1:${port}`, spoolDir: spool, respoolMs: [100, 300] });
  c.onMessage((m) => void got.push(m.text));
  await c.connect();
  return { got, c };
}
const record = (spool: string, r: Record<string, unknown>) => {
  mkdirSync(spool, { recursive: true });
  writeFileSync(join(spool, "child.reg"), JSON.stringify(r), { mode: 0o600 });
};

test("引き取り: 前の子が止められたまま殺された（控えも登録の外しも無い）→ 新しい center が 1 回だけ渡し、古い登録を外す", { timeout: 20_000 }, async () => {
  const b = await fakeBroker();
  const spool = join(mkdtempSync(join(tmpRoot, "a-")), "spool");
  const old = oldChild();
  const id = b.register();
  record(spool, { id, pid: old.pid, startedAt: Date.now(), procStart: procStart(old.pid!) });
  await stopThenKill(old);
  const { got, c } = await newCenter(spool, b.port);
  await sleep(500);
  await c.close();
  await b.close();
  assert.deepEqual(got, [`m-${id}`]);
  assert.equal(b.has(id), false);
  assert.deepEqual(readdirSync(spool), []);
});

test("引き取り: 前の子が途中まで控えに書いていた → 控えと引き取りで 1 回", { timeout: 20_000 }, async () => {
  const b = await fakeBroker();
  const spool = join(mkdtempSync(join(tmpRoot, "b-")), "spool");
  const old = oldChild();
  const id = b.register();
  record(spool, { id, pid: old.pid, startedAt: Date.now(), procStart: procStart(old.pid!) });
  // broker では受け取り済み・未確認、控えには書けていた
  spoolWrite(spool, 1, { from_id: "s", from_name: "sender", text: `m-${id}`, mode: "pull", meta: null }, () => {});
  await stopThenKill(old);
  const { got, c } = await newCenter(spool, b.port);
  await sleep(500);
  await c.close();
  await b.close();
  assert.deepEqual(got, [`m-${id}`]);
  assert.equal(b.has(id), false);
});

test("引き取り: 前の子が生きている → 登録を外さず、その子が控えに書いた分を受ける", { timeout: 20_000 }, async () => {
  const b = await fakeBroker();
  const spool = join(mkdtempSync(join(tmpRoot, "c-")), "spool");
  const old = oldChild();
  const id = b.register();
  record(spool, { id, pid: old.pid, startedAt: Date.now(), procStart: procStart(old.pid!) });
  spoolWrite(spool, 9, { from_id: "s", from_name: "sender", text: "late", mode: "pull", meta: null }, () => {});
  const { got, c } = await newCenter(spool, b.port);
  await sleep(500);
  await c.close();
  old.kill("SIGKILL");
  await b.close();
  assert.deepEqual(got, ["late"]);
  assert.equal(b.has(id), true);
});

test("引き取り: 記録が壊れている → 消して、身代わりは起きる", { timeout: 20_000 }, async () => {
  const b = await fakeBroker();
  const spool = join(mkdtempSync(join(tmpRoot, "d-")), "spool");
  mkdirSync(spool, { recursive: true });
  writeFileSync(join(spool, "child.reg"), "{broken");
  const { got, c } = await newCenter(spool, b.port);
  await c.close();
  await b.close();
  assert.deepEqual(got, []);
  assert.deepEqual(readdirSync(spool), []);
});

test("引き取り: 記録の pid が別の process に使い回されている → 死んだと見て引き取る", { timeout: 20_000 }, async () => {
  const b = await fakeBroker();
  const spool = join(mkdtempSync(join(tmpRoot, "e-")), "spool");
  const other = oldChild();
  const id = b.register();
  record(spool, { id, pid: other.pid, startedAt: Date.now() - 60_000, procStart: "1" });
  const { got, c } = await newCenter(spool, b.port);
  await sleep(500);
  await c.close();
  other.kill("SIGKILL");
  await b.close();
  assert.deepEqual(got, [`m-${id}`]);
  assert.equal(b.has(id), false);
});
