// 外向けの接続の守り（conn-guard.ts）: 読まない SSE は破棄・読む SSE は残る・上限で古い物から閉じる・loopback と ws と長い要求は切らない。
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { startHttpServer } from "../src/http.js";
import { waitUntil } from "./helpers/wait-until.js";
import type { ConnGuardOptions } from "../src/conn-guard.js";
import type { RemoteManager } from "../src/remotes.js";
import { createCenterServer, createSessionMcpServer } from "../src/server.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import { createSessionTokens } from "../src/session-auth.js";
import type { SessionManager } from "../src/sessions.js";
import { parseConfig } from "../src/config.js";
import type { RemoteControlSupervisor } from "../src/remote-control.js";
import type { ServerLink } from "../src/server-link.js";

const TOKEN = "test-token-0123456789";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function boot(guard: ConnGuardOptions, logs: string[] = []) {
  const config = parseConfig({}, "/tmp/c.json");
  const supervisor = { list: () => [], shutdown: async () => {} } as unknown as RemoteControlSupervisor;
  const link = { serverVersionOf: () => undefined } as unknown as ServerLink;
  const sessions = { list: () => [] } as unknown as SessionManager;
  const remotes = { scopeOf: () => ({ servers: undefined, out_of_scope: 0 }), list: () => [] } as unknown as RemoteManager;
  const events = createEventHub();
  const h = await startHttpServer({
    createServer: () => createCenterServer({ config, supervisor, link, sessions, remotes }),
    createSessionServer: (owner) => createSessionMcpServer({ remotes, owner }),
    sessionAuth: createSessionTokens(),
    core: createCore({ inputLocked: () => false }),
    events,
    port: 0,
    log: (m) => void logs.push(m),
    bind: "127.0.0.1",
    token: TOKEN,
    connGuard: guard,
  });
  return { h, events };
}

/** /events を開く生の client。read=false なら読まない（pause）。 */
function openSse(port: number, read: boolean): Promise<{ sock: net.Socket; closed: () => boolean; bytes: () => number }> {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`);
    });
    let n = 0;
    let closed = false;
    sock.on("close", () => (closed = true));
    sock.on("error", () => {});
    let first = true;
    sock.on("data", (d) => {
      n += d.length;
      if (first) {
        first = false;
        if (!read) sock.pause();
        resolve({ sock, closed: () => closed, bytes: () => n });
      }
    });
  });
}

const big = (n: number) => ({ reason: "updated", name: "a".repeat(n) }) as const;

test("読まない SSE は破棄され、読む SSE は残る", async () => {
  const { h, events } = await boot({ isLocal: () => false, maxWritable: 256 * 1024, checkMs: 50, logMs: 1e9 });
  try {
    const slow = await openSse(h.port, false);
    const fast = await openSse(h.port, true);
    for (let i = 0; i < 40; i++) {
      events.publish(big(512 * 1024));
      await sleep(20);
    }
    await sleep(200);
    slow.sock.resume(); // 一時停止の socket は close を出さないので、読み始めて終わりを確かめる
    await sleep(500);
    assert.equal(slow.closed(), true, "読まない接続が残った");
    assert.equal(fast.closed(), false);
    assert.ok(fast.bytes() > 0);
    fast.sock.destroy();
  } finally {
    await h.close();
  }
});

test("進まない書き込み（drain が来ない）は stallMs で破棄される", async () => {
  const { h, events } = await boot({ isLocal: () => false, maxWritable: 1e12, stallMs: 300, checkMs: 50, logMs: 1e9 });
  try {
    const slow = await openSse(h.port, false);
    for (let i = 0; i < 60; i++) {
      events.publish(big(512 * 1024));
      await sleep(10);
    }
    await sleep(500);
    slow.sock.resume();
    await waitUntil("読まない接続が閉じる", () => slow.closed());
    assert.equal(slow.closed(), true);
  } finally {
    await h.close();
  }
});

test("1 address の上限を越えたら、いちばん古い購読から閉じる", async () => {
  const { h } = await boot({ isLocal: () => false, perAddress: 3, total: 100, checkMs: 1e9, logMs: 1e9 });
  try {
    const c: Awaited<ReturnType<typeof openSse>>[] = [];
    for (let i = 0; i < 5; i++) {
      c.push(await openSse(h.port, true));
      await sleep(5);
    }
    await sleep(100);
    assert.deepEqual(c.map((x) => x.closed()), [true, true, false, false, false]);
    c.forEach((x) => x.sock.destroy());
  } finally {
    await h.close();
  }
});

test("全体の上限を越えたら、いちばん古い購読から閉じる", async () => {
  const { h } = await boot({ isLocal: () => false, perAddress: 100, total: 2, checkMs: 1e9, logMs: 1e9 });
  try {
    const c: Awaited<ReturnType<typeof openSse>>[] = [];
    for (let i = 0; i < 3; i++) {
      c.push(await openSse(h.port, true));
      await sleep(5);
    }
    await sleep(100);
    assert.deepEqual(c.map((x) => x.closed()), [true, false, false]);
    c.forEach((x) => x.sock.destroy());
  } finally {
    await h.close();
  }
});

test("loopback は数えず・閉じない（読まなくても）", async () => {
  const { h, events } = await boot({ perAddress: 1, total: 1, maxWritable: 256 * 1024, checkMs: 50, logMs: 1e9 });
  try {
    const c = [await openSse(h.port, true), await openSse(h.port, true), await openSse(h.port, false)];
    for (let i = 0; i < 20; i++) {
      events.publish(big(512 * 1024));
      await sleep(20);
    }
    await sleep(300);
    assert.deepEqual(c.map((x) => x.closed()), [false, false, false]);
    c.forEach((x) => x.sock.destroy());
  } finally {
    await h.close();
  }
});

test("SSE でない長い要求の接続は、上限・点検で閉じない", async () => {
  const { h } = await boot({ isLocal: () => false, perAddress: 1, total: 1, stallMs: 100, maxWritable: 1, checkMs: 30, logMs: 1e9 });
  try {
    // 認証が通らず応答待ちにならない代わりに、header を途中まで送った要求（長い要求の待ち）を保つ
    const s = net.connect(h.port, "127.0.0.1");
    s.on("error", () => {});
    let closed = false;
    s.on("close", () => (closed = true));
    await new Promise((r) => s.once("connect", r));
    s.write(`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${h.port}\r\nContent-Length: 100\r\n\r\n`);
    const a = await openSse(h.port, true);
    const b = await openSse(h.port, true);
    await sleep(400);
    assert.equal(closed, false);
    a.sock.destroy();
    b.sock.destroy();
    s.destroy();
  } finally {
    await h.close();
  }
});

test("10 分ごとの log は address ごとの数を 1 行で出し、半分を越えたら warn", async () => {
  const logs: string[] = [];
  const { h } = await boot({ isLocal: () => false, perAddress: 4, total: 100, logMs: 100, checkMs: 1e9 }, logs);
  try {
    const c = [await openSse(h.port, true), await openSse(h.port, true), await openSse(h.port, true)];
    await sleep(250);
    assert.ok(logs.some((l) => l.startsWith("warn: 接続") && l.includes("127.0.0.1=3")), logs.join("\n"));
    assert.ok(!logs.join("\n").includes(TOKEN));
    c.forEach((x) => x.sock.destroy());
  } finally {
    await h.close();
  }
});

// ---- 守りだけを素の node:http に付けた test（node と bun の両方で流す: npm run test:bun） ----
import http from "node:http";
import { attachConnGuard } from "../src/conn-guard.js";
import { WebSocketServer, WebSocket } from "ws";

async function plain(guard: ConnGuardOptions, handler: http.RequestListener) {
  const srv = http.createServer(handler);
  const g = attachConnGuard(srv, { isLocal: () => false, logMs: 1e9, ...guard }, () => {});
  const wss = new WebSocketServer({ server: srv });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as net.AddressInfo).port;
  return {
    port,
    async close() {
      g.close();
      wss.close();
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    },
  };
}

/** 生の client。read=false は読まない、delay は 1 回の読みの間（ms）。 */
function rawGet(port: number, path: string, read: "none" | "all" | { delayMs: number }) {
  const sock = net.connect(port, "127.0.0.1", () => sock.write(`GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`));
  let closed = false;
  let bytes = 0;
  sock.on("close", () => (closed = true));
  sock.on("error", () => {});
  sock.pause();
  if (read === "all") sock.on("data", (d) => (bytes += d.length)).resume();
  else if (read !== "none") {
    const step = () => {
      if (closed) return;
      const c = sock.read(4096) as Buffer | null;
      if (c) bytes += c.length;
      setTimeout(step, read.delayMs);
    };
    sock.on("readable", () => {});
    setTimeout(step, 50);
  }
  return { sock, closed: () => closed, bytes: () => bytes };
}

const chunk = Buffer.alloc(256 * 1024, 97);
const sseHead = { "content-type": "text/event-stream" };

test("[plain] 読まれない SSE は stallMs で破棄される", async () => {
  const h = await plain({ stallMs: 400, checkMs: 40 }, (_q, res) => {
    res.writeHead(200, sseHead);
    const t = setInterval(() => res.write(chunk), 10);
    res.on("close", () => clearInterval(t));
  });
  try {
    const c = rawGet(h.port, "/", "none");
    const t = setTimeout(() => c.sock.resume(), 1200); // 一時停止の socket は close を出さない
    try {
      await waitUntil("止まった接続が閉じる", () => c.closed());
    } finally {
      clearTimeout(t);
    }
    c.sock.resume();
    assert.equal(c.closed(), true);
  } finally {
    await h.close();
  }
});

test("[plain] 少しずつ読む SSE・待機中（書く物が無い）の SSE は切れない", async () => {
  const h = await plain({ stallMs: 300, checkMs: 40, maxWritable: 1e12 }, (q, res) => {
    res.writeHead(200, sseHead);
    res.write(": open\n\n");
    if (q.url === "/trickle") {
      const t = setInterval(() => res.write("x".repeat(8192)), 20);
      res.on("close", () => clearInterval(t));
    }
  });
  try {
    const trickle = rawGet(h.port, "/trickle", { delayMs: 20 });
    const idle = rawGet(h.port, "/idle", "all");
    await sleep(1500);
    assert.equal(trickle.closed(), false, "少しずつ読む接続が切れた");
    assert.equal(idle.closed(), false, "待機中の接続が切れた");
    assert.ok(trickle.bytes() > 8192);
    trickle.sock.destroy();
    idle.sock.destroy();
  } finally {
    await h.close();
  }
});

test("[plain] 大きい応答を読んでいる途中（量が maxWritable を越える）は切れない・keep-alive の次の SSE も守られる", async () => {
  const h = await plain({ stallMs: 400, checkMs: 40, maxWritable: 64 * 1024 }, (q, res) => {
    if (q.url === "/big") {
      res.writeHead(200, { "content-length": String(chunk.length * 40) });
      for (let i = 0; i < 40; i++) res.write(chunk);
      res.end();
    } else res.writeHead(200).end("ok");
  });
  try {
    const c = rawGet(h.port, "/big", { delayMs: 5 });
    await sleep(1200);
    assert.equal(c.closed(), false, "読んでいる大きい応答が切れた");
    assert.ok(c.bytes() > 0);
    c.sock.destroy();
  } finally {
    await h.close();
  }
});

test("[plain] keep-alive の 1 つ目の応答が終わった後に、2 つ目が SSE で読まれなければ破棄される", async () => {
  const h = await plain({ stallMs: 400, checkMs: 40 }, (q, res) => {
    if (q.url === "/sse") {
      res.writeHead(200, sseHead);
      const t = setInterval(() => res.write(chunk), 10);
      res.on("close", () => clearInterval(t));
    } else res.writeHead(200).end("ok");
  });
  try {
    const sock = net.connect(h.port, "127.0.0.1");
    let closed = false;
    sock.on("close", () => (closed = true));
    sock.on("error", () => {});
    await new Promise((r) => sock.once("connect", r));
    sock.write("GET /a HTTP/1.1\r\nHost: x\r\n\r\n");
    await sleep(100);
    sock.pause();
    sock.write("GET /sse HTTP/1.1\r\nHost: x\r\n\r\n");
    await sleep(1000);
    sock.resume();
    await sleep(300);
    assert.equal(closed, true);
  } finally {
    await h.close();
  }
});

test("[plain] ws は読まれなくても守りの外で切れない", async () => {
  const h = await plain({ stallMs: 100, checkMs: 30, maxWritable: 1 }, (_q, res) => res.writeHead(200).end("ok"));
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
    let closed = false;
    ws.on("close", () => (closed = true));
    ws.on("error", () => {});
    await new Promise((r) => ws.once("open", r));
    await sleep(500);
    assert.equal(closed, false);
    ws.terminate();
  } finally {
    await h.close();
  }
});
