/**
 * 身代わりの子が止められた時に、broker に登録を残さない事（本物の子 process と、偽の broker）。
 * ready の直後・登録の途中・起動の直後の SIGTERM、ready の直後に stdin を閉じる、SIGKILL（親が引き取って外す）。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createProcessStandInClient } from "../src/stand-in.js";
import type { LinkInbound } from "../src/server-link.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; !f() && Date.now() < end; ) await sleep(25);
};

/** 登録の時に、その登録宛ての message を 1 件積む偽の broker（外すと未読を消す）。registerDelayMs で登録の返事を遅らせる。 */
function fakeBroker(o: { registerDelayMs?: number; onRegister?: () => void } = {}) {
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
    "/heartbeat": (b) => (peers.has(String(b.id)) ? { ok: true } : { ok: false, error: "unknown peer" }),
    "/list-peers": () => [...peers.values()],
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
      const answer = () => res.end(JSON.stringify(h ? h(body ? JSON.parse(body) : {}) : { ok: false }));
      if (req.url === "/register") {
        o.onRegister?.();
        if (o.registerDelayMs) return void setTimeout(answer, o.registerDelayMs);
      }
      answer();
    });
  });
  return new Promise<{ port: number; close: () => Promise<void>; count: (n: string) => number; registered: () => number }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        close: () => new Promise((r) => server.close(() => r())),
        count: (n) => [...peers.values()].filter((p) => p.name === n).length,
        registered: () => np - 1,
      }),
    ),
  );
}

const cli = join(import.meta.dirname, "../src/cli.ts");
const envOf = (port: number): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  AGENT_MESSENGER_HOST: "127.0.0.1",
  AGENT_MESSENGER_PORT: String(port),
  AGENT_MESSENGER_DISCOVERY: "off",
});

/** 子を直に起動する。stdout の message の本文を集める。 */
function child(port: number) {
  const c = spawn(process.execPath, ["--import", "tsx", cli, "stand-in", "--name", "alpha-cap"], { env: envOf(port), stdio: ["pipe", "pipe", "pipe"] });
  c.stderr!.resume();
  const got: string[] = [];
  let onReady: () => void = () => {};
  createInterface({ input: c.stdout! }).on("line", (l) => {
    let v: { ready?: boolean; message?: { text: string } };
    try {
      v = JSON.parse(l) as typeof v;
    } catch {
      return;
    }
    if (v.ready) onReady();
    if (v.message) got.push(v.message.text);
  });
  const exited = new Promise<void>((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once("close", () => r())));
  return { c, got, exited, ready: (f: () => void) => (onReady = f) };
}

for (const how of ["SIGTERM", "stdin"] as const)
  test(`止める 1: ready の直後に ${how === "SIGTERM" ? "SIGTERM" : "stdin を閉じる"}。登録が残らず、届いていた message が 1 回だけ渡る`, { timeout: 60_000 }, async () => {
    const broker = await fakeBroker();
    try {
      const k = child(broker.port);
      k.ready(() => (how === "SIGTERM" ? k.c.kill("SIGTERM") : k.c.stdin!.end()));
      await k.exited;
      assert.equal(k.c.signalCode, null, "受け手が無いまま signal で死んだ");
      assert.equal(broker.count("alpha-cap"), 0, "登録が残った");
      assert.deepEqual(k.got, ["m-p1"]);
    } finally {
      await broker.close();
    }
  });

test("止める 2: 登録の途中に SIGTERM。登録が済むのを待ち、受け取り切って外してから終わる", { timeout: 60_000 }, async () => {
  let k: ReturnType<typeof child> | null = null;
  const broker = await fakeBroker({ registerDelayMs: 300, onRegister: () => k?.c.kill("SIGTERM") });
  try {
    k = child(broker.port);
    await k.exited;
    assert.equal(k.c.signalCode, null, "受け手が無いまま signal で死んだ");
    assert.equal(broker.registered(), 1);
    assert.equal(broker.count("alpha-cap"), 0, "登録が残った");
    assert.deepEqual(k.got, ["m-p1"]);
  } finally {
    await broker.close();
  }
});

test("止める 3: 起動の直後に SIGTERM。何も残らない", { timeout: 60_000 }, async () => {
  const broker = await fakeBroker();
  try {
    const k = child(broker.port);
    await sleep(50);
    k.c.kill("SIGTERM");
    await k.exited;
    await sleep(200);
    assert.equal(broker.count("alpha-cap"), 0, "登録が残った");
  } finally {
    await broker.close();
  }
});

test("止める 4: 親（center）の client で ready の直後に close。登録が残らず、message が 1 回だけ渡る", { timeout: 60_000 }, async () => {
  const broker = await fakeBroker();
  try {
    for (let i = 0; i < 3; i++) {
      const got: string[] = [];
      const s = createProcessStandInClient("alpha-cap", () => {}, { command: [process.execPath, "--import", "tsx", cli, "stand-in", "--name", "alpha-cap"], env: envOf(broker.port), readyTimeoutMs: 20_000 });
      s.onMessage((m: LinkInbound) => void got.push(m.text));
      await s.connect();
      await s.close();
      assert.equal(broker.count("alpha-cap"), 0, `${i} 回目: 登録が残った`);
      assert.deepEqual(got, [`m-p${i + 1}`]);
    }
  } finally {
    await broker.close();
  }
});

test("止める 5: 子を SIGKILL。center が子の登録の未読を引き取り、登録を外す（1 回だけ渡る）", { timeout: 60_000 }, async () => {
  const broker = await fakeBroker();
  try {
    const got: string[] = [];
    let kid: ChildProcess | null = null;
    const logs: string[] = [];
    const s = createProcessStandInClient("alpha-cap", (l) => void logs.push(l), {
      command: [process.execPath, "--import", "tsx", cli, "stand-in", "--name", "alpha-cap"],
      env: envOf(broker.port),
      readyTimeoutMs: 20_000,
      onSpawn: (c) => (kid = c),
    });
    s.onMessage((m: LinkInbound) => void got.push(m.text));
    await s.connect();
    (kid as unknown as ChildProcess).kill("SIGKILL");
    await until(() => broker.count("alpha-cap") === 0 && got.length > 0);
    await s.close();
    assert.equal(broker.count("alpha-cap"), 0, "登録が残った");
    assert.deepEqual(got, ["m-p1"]);
    assert.ok(!logs.some((l) => l.includes("m-p1")), "本文を log に出さない");
  } finally {
    await broker.close();
  }
});
