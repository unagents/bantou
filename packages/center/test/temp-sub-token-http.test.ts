// 一時チャットの token（役割 sub）を center の http の口の全部に当て、許した物だけが通る事を本物の http で見る。
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import { startHttpServer } from "../src/http.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createCenterServer, createSessionMcpServer } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import { handleGate } from "../src/temp/tool-gate.js";
import { tempKey } from "../src/temp/types.js";
import type { RemoteManager } from "../src/remotes.js";
import type { SessionManager } from "../src/sessions.js";
import type { RemoteControlSupervisor } from "../src/remote-control.js";
import type { ServerLink } from "../src/server-link.js";

const EXTERNAL = "test-token-0123456789";

test("sub の token は /temp-gate と /mcp/session の許した道具だけ。他の口は 401。閉じた後は全部 401。token は log に出ない", async () => {
  const tokens = createSessionTokens();
  const logs: string[] = [];
  const hits: string[] = [];
  const config = parseConfig({}, "/tmp/c.json");
  const supervisor = { list: () => [], shutdown: async () => {} } as unknown as RemoteControlSupervisor;
  const link = { serverVersionOf: () => undefined } as unknown as ServerLink;
  const remotes = { scopeOf: () => ({ servers: undefined, out_of_scope: 0 }), list: () => [] } as unknown as RemoteManager;
  const h = await startHttpServer({
    createServer: () => createCenterServer({ config, supervisor, link, sessions: {} as unknown as SessionManager, remotes }),
    createSessionServer: (owner) => createSessionMcpServer({ remotes, owner: owner.replace(/#temp$/, ""), sub: { key: owner, conversations: { page: () => ({ events: [], oldestSeq: null, headSeq: 0, epoch: "", hasOlder: false, truncatedBefore: false, partial: [] }) } } }),
    sessionAuth: tokens,
    core: createCore({ inputLocked: () => false }),
    events: createEventHub(),
    graphql: async (_req, res) => {
      hits.push("graphql");
      res.writeHead(200).end("{}");
    },
    onStatusLine: () => void hits.push("status-line"),
    onHook: () => void hits.push("hook"),
    tempGate: (r) => handleGate({ authenticate: (n, t) => tokens.authenticate(n, t) }, r),
    port: 0,
    log: (m) => void logs.push(m),
    bind: "127.0.0.1",
    token: EXTERNAL,
  });
  const base = `http://127.0.0.1:${h.port}`;
  const key = tempKey("m");
  const sub = tokens.issueSub(key);
  try {
    const call = (path: string, init: { method?: string; body?: string; session?: string; token?: string }) =>
      fetch(base + path, { method: init.method ?? "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${init.token ?? sub}`, ...(init.session ? { "x-bantou-session": init.session } : {}) }, body: init.body }).then(async (r) => (await r.text().catch(() => ""), r.status));
    const gate = (token = sub) => call("/temp-gate", { session: key, token, body: JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } }) });
    const initBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    const closed = async () => {
      const out: Record<string, number> = {};
      out.gate = await gate();
      out.mcpSession = await call("/mcp/session", { session: key, body: initBody });
      return out;
    };
    // 許した物
    assert.equal(await gate(), 200);
    assert.equal(await call("/mcp/session", { session: key, body: initBody }), 200);
    // 許さない物（sub の token は外向けの口・main の口・main の名前では通らない）
    const denied: [string, { method?: string; session?: string; body?: string }][] = [
      ["/graphql", { body: '{"query":"{__typename}"}' }],
      ["/events", { method: "GET" }],
      ["/mcp", { body: initBody }],
      ["/sessions/m/hook", { body: "{}" }],
      ["/sessions/m/status-line", { body: "{}" }],
      ["/sessions/m/input", { body: "{}" }],
      ["/sessions/m/output", { method: "GET" }],
      ["/mcp/session", { session: "m", body: initBody }], // main の名前では通らない
      ["/mcp/session", { session: "m#temp", token: "wrong", body: initBody } as never],
    ];
    for (const [path, init] of denied) assert.equal(await call(path, init), 401, path);
    assert.deepEqual(hits, []); // graphql・hook・status-line の handler に届かない
    // 他の一時チャットの鍵・main の token を sub の鍵で使えない
    const mainTok = tokens.issue("m");
    assert.equal(await gate(mainTok), 401);
    // 閉じた後は全部 401
    tokens.revokeSub(key);
    const after = await closed();
    assert.equal(after.gate, 401);
    assert.equal(after.mcpSession, 401);
    for (const [path, init] of denied) assert.equal(await call(path, init), 401, `閉じた後 ${path}`);
    // token は log に出ない
    assert.ok(!logs.some((l) => l.includes(sub)), "log に token が出た");
  } finally {
    await h.close();
  }
});
