// terminal relay (web): a status message and an error body that carry the center's address (a connection error's
// raw text) reach the browser as a fixed sentence, never the URL / host / IP / port.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp, createRouter, toNodeListener } from "h3";
import { TerminalError, createRedactor, hideAddress, type CenterClient } from "bantou-center-client";
import { createOutputHandler, toHttpError } from "../../../../server/utils/terminal/handlers";

const RAW = "http://center.example.invalid:7910/sessions/live/output に接続できない: connect ECONNREFUSED 192.0.2.1:7910";
const ADDRESS = /example\.invalid|192\.0\.2\.1|7910|:\/\//;

describe("terminal relay: no center address to the browser", () => {
  let server: Server;
  let base = "";
  const redactor = createRedactor({ selectTarget: async () => undefined });
  const client = {
    redactor,
    safeText: async (t: string) => hideAddress(await redactor.text(t)),
    safeTextSync: (t: string) => hideAddress(redactor.textSync(t)),
    terminal: {
      openOutput(session: string, o: { onStatus?: (s: unknown) => void }) {
        queueMicrotask(() => o.onStatus?.({ session, state: "retrying", message: RAW }));
        return { stop() {} };
      },
    },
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
  });

  it("error body (toHttpError)", async () => {
    const e = await toHttpError(client, new TerminalError(RAW));
    const s = JSON.stringify(e.data);
    assert.ok(!ADDRESS.test(s), s);
    assert.equal(e.statusCode, 502);
  });
});
