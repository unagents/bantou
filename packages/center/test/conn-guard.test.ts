// 外向けの接続の守り（conn-guard.ts）: 読まない SSE は破棄・読む SSE は残る・上限で古い物から閉じる・loopback と ws と長い要求は切らない。
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { startHttpServer } from "../src/http.js";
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
    for (let i = 0; i < 40 && !slow.closed(); i++) await sleep(50);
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
