// session の process が終わった時に、その session の鍵でつないだ MCP の接続を閉じる。上限に当たった時の空け方。
import assert from "node:assert/strict";
import { test } from "node:test";
import { startHttpServer } from "../src/http.js";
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

async function boot(maxSessions: number) {
  const config = parseConfig({}, "/tmp/c.json");
  const supervisor = { list: () => [], shutdown: async () => {} } as unknown as RemoteControlSupervisor;
  const link = { serverVersionOf: () => undefined } as unknown as ServerLink;
  const remotes = { scopeOf: () => ({ servers: undefined, out_of_scope: 0 }), list: () => [] } as unknown as RemoteManager;
  const tokens = createSessionTokens();
  const logs: string[] = [];
  const h = await startHttpServer({
    createServer: () => createCenterServer({ config, supervisor, link, sessions: {} as unknown as SessionManager, remotes }),
    createSessionServer: (owner) => createSessionMcpServer({ remotes, owner }),
    sessionAuth: tokens,
    core: createCore({ inputLocked: () => false }),
    events: createEventHub(),
    port: 0,
    log: (m) => void logs.push(m),
    maxSessions,
    bind: "127.0.0.1",
    token: TOKEN,
  });
  const url = `http://127.0.0.1:${h.port}/mcp/session`;
  const H = (token: string, name: string): Record<string, string> => ({ "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, "x-bantou-session": name });
  const init = (token: string, name: string) =>
    fetch(url, { method: "POST", headers: H(token, name), body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } } }) });
  const ping = (token: string, name: string, sid: string) =>
    fetch(url, { method: "POST", headers: { ...H(token, name), "mcp-session-id": sid }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) }).then(async (r) => (await r.text().catch(() => ""), r.status));
  /** 起こす（token を発行して接続する）。 */
  const launch = async (name: string) => {
    const token = tokens.issue(name);
    const r = await init(token, name);
    await r.text().catch(() => "");
    return { token, status: r.status, sid: r.headers.get("mcp-session-id") ?? "" };
  };
  return { h, tokens, logs, launch, ping };
}

test("40 回の起こし直し（落ちて issue し直す）で接続の数が増え続けない", async () => {
  const { h, launch } = await boot(4);
  try {
    for (let i = 0; i < 40; i++) assert.equal((await launch("a")).status, 200, `起こし直し ${i}`);
  } finally {
    await h.close();
  }
});

test("40 回の起こし直し（止めて revoke、また起こす）でも増え続けない。動いている別 session の接続は切れない", async () => {
  const { h, launch, tokens, ping } = await boot(4);
  try {
    const b = await launch("b");
    for (let i = 0; i < 40; i++) {
      const a = await launch("a");
      assert.equal(a.status, 200, `起こし直し ${i}`);
      tokens.revoke("a");
      assert.equal(await ping(a.token, "a", a.sid), 401); // 鍵が失効した
    }
    assert.notEqual(await ping(b.token, "b", b.sid), 404);
    assert.equal(tokens.has("b"), true);
  } finally {
    await h.close();
  }
});

test("process が終わると、その session の接続は閉じる。新しい process の接続は、前の process の後始末で閉じない", async () => {
  const { h, launch, tokens, ping } = await boot(8);
  try {
    const old = await launch("a");
    const next = await launch("a"); // 起こし直し（前の process の接続は閉じる）
    assert.equal(await ping(next.token, "a", old.sid), 404);
    assert.notEqual(await ping(next.token, "a", next.sid), 404);
    // 前の process の終わりの知らせが遅れて来る場合は revoke が現在の鍵に対してだけ働く: 新しい process が終われば新しい接続も閉じる
    tokens.revoke("a");
    assert.equal(tokens.has("a"), false);
    const again = await launch("a");
    assert.notEqual(await ping(again.token, "a", again.sid), 404);
  } finally {
    await h.close();
  }
});

test("上限に当たった時: 一番古く使われていない session の接続から閉じて空ける。動いている他の接続は切れない。log は 1 回だけ", async () => {
  const { h, launch, ping, logs } = await boot(3);
  try {
    const a = await launch("a");
    const b = await launch("b");
    const c = await launch("c");
    assert.notEqual(await ping(b.token, "b", b.sid), 404); // b・c を使った（a が一番古い）
    assert.notEqual(await ping(c.token, "c", c.sid), 404);
    const d = await launch("d"); // 上限
    assert.equal(d.status, 200);
    assert.equal(await ping(a.token, "a", a.sid), 404);
    assert.notEqual(await ping(b.token, "b", b.sid), 404);
    assert.notEqual(await ping(c.token, "c", c.sid), 404);
    const e = await launch("e"); // もう 1 度当たる
    assert.equal(e.status, 200);
    assert.equal(logs.filter((l) => l.includes("上限") && l.includes("達した")).length, 1);
  } finally {
    await h.close();
  }
});
