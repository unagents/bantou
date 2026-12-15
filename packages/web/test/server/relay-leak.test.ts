import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { createAttachments, createGraphqlRelay } from "bantou-center-client";
import { relayStream } from "../../server/utils/relay-stream";
import { registerRelay } from "../../server/utils/relay-registry";

// 偽 center: 開いている接続の数を数える。query が 500・空の本文・購読を途中で切る、を繰り返した後に接続が残らない事。
async function fake() {
  const conns = new Set<unknown>();
  const server = createServer((req, res: ServerResponse) => {
    if (req.url?.includes("attachments")) { res.writeHead(404); res.end("x".repeat(1000)); return; }
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      if (b.includes("subscription")) { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: 1\n\n"); return; }
      if (b.includes("current")) { res.writeHead(500); res.end(); return; }
      res.writeHead(500, { "content-type": "text/plain" });
      res.write("e".repeat(100_000)); // 本文が大きい 500
      res.end();
    });
  });
  server.on("connection", (s) => { conns.add(s); s.on("close", () => conns.delete(s)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, conns, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const settle = () => new Promise((r) => setTimeout(r, 300));

describe("接続が残らない", () => {
  it("購読を開いて切る・query が 500・添付が 404 を繰り返しても、center の開いている接続が増えない", async () => {
    const f = await fake();
    const target = async () => ({ url: f.url, token: "t" }) as never;
    const relay = createGraphqlRelay({ getTarget: target, guard: false });
    const att = createAttachments({ getTarget: target } as never);
    for (let i = 0; i < 150; i++) {
      const ac = new AbortController();
      const r = await relay.forward('{"query":"subscription{x}"}', "text/event-stream", ac.signal);
      const s = relayStream(r.body, r.close);
      s.body.on("error", () => {});
      await new Promise((res) => s.body.once("data", res));
      s.close();
      const q = await relay.forward('{"query":"{x}"}', "application/json");
      q.close();
      await att.read("s1", "a.png").catch(() => {});
    }
    await settle();
    await settle();
    const n = f.conns.size;
    f.server.close();
    f.server.closeAllConnections();
    assert.ok(n <= 8, `残った接続: ${n}`);
  });
  it("1 利用者の上限を越えたら古い物から閉じる", () => {
    const closed: number[] = [];
    const log = { warn() {} };
    for (let i = 0; i < 40; i++) registerRelay("u", () => closed.push(i), log);
    assert.deepEqual(closed, [0, 1, 2, 3, 4, 5, 6, 7]);
  });
});
