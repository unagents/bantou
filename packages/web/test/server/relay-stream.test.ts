import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";
import { createGraphqlRelay } from "bantou-center-client";
import { relayStream } from "../../server/utils/relay-stream";

// 偽 center の購読の途中で center を止めると、ブラウザ側の応答（relay の body）が閉じる。起こし直すと次の購読が通る。
async function fake(): Promise<{ server: Server; open: Set<ServerResponse>; url: string }> {
  const open = new Set<ServerResponse>();
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: 1\n\n");
    open.add(res);
    res.on("close", () => open.delete(res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, open, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
async function subscribe(url: string, idleMs?: number) {
  const relay = createGraphqlRelay({ getTarget: async () => ({ url, token: "t" }) as never, guard: false });
  const reply = await relay.forward('{"query":"subscription{x}"}', "text/event-stream");
  return relayStream(reply.body, reply.close, idleMs);
}
const ended = (s: NodeJS.ReadableStream) => new Promise<string>((res) => { let t = ""; s.on("data", (c) => (t += c)); s.on("close", () => res(t)); s.on("end", () => res(t)); });

describe("relayStream", () => {
  const servers: Server[] = [];
  after(() => servers.forEach((s) => s.close()));

  it("center の接続が切れたら、ブラウザへの応答も閉じる", async () => {
    const f = await fake();
    servers.push(f.server);
    const { body } = await subscribe(f.url);
    const done = ended(body);
    await new Promise((r) => setTimeout(r, 100));
    for (const r of f.open) r.destroy();
    assert.match(await done, /data: 1/);
    assert.ok(body.destroyed || body.writableEnded);
  });

  it("center が黙って止まったら、無音の上限で閉じる", async () => {
    const f = await fake();
    servers.push(f.server);
    const { body } = await subscribe(f.url, 150);
    assert.match(await ended(body), /data: 1/);
    for (const r of f.open) r.destroy();
  });

  it("起こし直した center への次の購読が通る", async () => {
    const f = await fake();
    servers.push(f.server);
    const a = await subscribe(f.url);
    const done = ended(a.body);
    await new Promise((r) => setTimeout(r, 50));
    for (const r of f.open) r.destroy();
    await done;
    const b = await subscribe(f.url);
    const got = ended(b.body);
    await new Promise((r) => setTimeout(r, 50));
    b.close();
    assert.match(await got, /data: 1/);
  });
});
