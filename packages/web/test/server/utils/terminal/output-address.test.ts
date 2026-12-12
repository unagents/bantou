// terminal relay (web): a connection failure to the center (its raw text names the address) reaches the browser only as
// the fixed sentence of its kind (made where it fails, in bantou-center-client), never the URL / host / IP / port.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp, createRouter, toNodeListener } from "h3";
import { createRedactor, createTerminals, type CenterClient } from "bantou-center-client";
import { createOutputHandler, toHttpError } from "../../../../server/utils/terminal/handlers";

const RAW = "connect ECONNREFUSED 192.0.2.1:7910 http://center.example.invalid:7910/sessions/live/output";
const refused = (async () => {
  throw Object.assign(new TypeError(`fetch failed ${RAW}`), { cause: Object.assign(new Error(RAW), { code: "ECONNREFUSED" }) });
}) as unknown as typeof fetch;
const ADDRESS = /example\.invalid|192\.0\.2\.1|7910|:\/\//;

describe("terminal relay: no center address to the browser", () => {
  let server: Server;
  let base = "";
  const redactor = createRedactor({ selectTarget: async () => undefined });
  const client = {
    redactor,
    safeText: async (t: string) => await redactor.text(t),
    safeTextSync: (t: string) => redactor.textSync(t),
    terminal: createTerminals({
      getTarget: async () => ({ url: "http://center.example.invalid:7910/mcp", token: "tok-0123456789ab", source: "remote" }),
      fetch: refused,
    }),
  } as unknown as CenterClient;
  before(async () => {
    const app = createApp();
    const router = createRouter();
    router.get("/api/sessions/:name/output", createOutputHandler(() => client));
    app.use(router);
    server = createServer(toNodeListener(app));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("status frame message", async () => {
    const ac = new AbortController();
    const res = await fetch(base + "/api/sessions/live/output", { signal: ac.signal });
    const reader = res.body!.getReader();
    let text = "";
    while (!/event: status[^\n]*\ndata: [^\n]*\n/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString();
    }
    ac.abort();
    assert.match(text, /event: status/);
    assert.ok(!ADDRESS.test(text), text);
    assert.match(text, /center に接続を拒まれた/);
  });

  it("error body (toHttpError)", async () => {
    const failure = await client.terminal.input("live", "QQ==").then(() => undefined, (x: unknown) => x);
    const e = await toHttpError(client, failure);
    const s = JSON.stringify(e.data);
    assert.match(s, /center に接続を拒まれた/);
    assert.ok(!ADDRESS.test(s), s);
    assert.equal(e.statusCode, 502);
  });
});
