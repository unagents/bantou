import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import net, { type AddressInfo } from "node:net";
import { after, describe, it } from "node:test";
import { createApp, toNodeListener } from "h3";
import { registerRelay } from "../../server/utils/relay-registry";

// 本物の handler（server/api/graphql.post.ts）を h3 で起こし、偽 center へ中継させる。
// 購読を途中で切る（読まずに・読んだ後に FIN・RST で）を繰り返した後に、center への接続が残らない事を見る。
// 偽 center は event を流し続けて、応答の buffer を詰まらせる（直す前の code では、ここで接続が残る）。

const conns = new Set<net.Socket>();
const center: Server = createServer((req, res: ServerResponse) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    if (b.includes("subscription")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      // 初めに 3MB を一気に流して（読まない相手の buffer を詰める）、あとは小さい event を流し続ける
      let burst = 48;
      const pump = () => {
        if (res.destroyed) return;
        while (burst > 0) { burst--; if (!res.write(`data: ${"x ".repeat(32_000)}\n\n`)) { res.once("drain", pump); return; } }
        res.write(`data: ${"x ".repeat(500)}\n\n`);
        setTimeout(pump, 50);
      };
      pump();
      return;
    }
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("e".repeat(100_000));
  });
});
center.on("connection", (s) => { conns.add(s); s.on("close", () => conns.delete(s)); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let web: Server | undefined;
async function boot(): Promise<number> {
  await new Promise<void>((r) => center.listen(0, "127.0.0.1", r));
  process.env.CENTER_URL = `http://127.0.0.1:${(center.address() as AddressInfo).port}`;
  process.env.CENTER_TOKEN = "t-0123456789";
  const handler = (await import("../../server/api/graphql.post")).default;
  const app = createApp();
  app.use("/api/graphql", handler);
  web = createServer(toNodeListener(app));
  await new Promise<void>((r) => web!.listen(0, "127.0.0.1", r));
  return (web.address() as AddressInfo).port;
}

function request(port: number, query: string, accept: string): net.Socket {
  const body = JSON.stringify({ query });
  const s = net.connect(port, "127.0.0.1");
  s.on("error", () => {});
  s.write(`POST /api/graphql HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\naccept: ${accept}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  return s;
}

describe("接続が残らない", () => {
  after(() => {
    web?.closeAllConnections();
    web?.close();
    center.closeAllConnections();
    center.close();
  });

  it("購読を（読まずに・FIN・RST で）途中で切り、query が 500 でも、center の接続が残らない", async () => {
    const port = await boot();
    const N = 60;
    for (let round = 0; round < N / 20; round++) {
      await Promise.all(
        Array.from({ length: 20 }, async (_, k) => {
          const i = round * 20 + k;
          const s = request(port, "subscription Sub { x }", "text/event-stream");
          if (i % 3 !== 0) s.on("data", () => {});
          else s.pause(); // 読まない: 応答の buffer が詰まる
          await sleep(300);
          if (i % 3 === 1) s.end();
          else if (i % 3 === 2) s.resetAndDestroy();
          else s.destroy();
          const q = request(port, "query Q { x }", "application/json");
          q.on("data", () => {});
          await sleep(100);
          q.destroy();
        }),
      );
    }
    let n = conns.size;
    for (let t = 0; t < 100 && n > 0; t++) { await sleep(100); n = conns.size; } // 閉じるのを最大 10 秒待つ
    assert.equal(n, 0, `残った接続: ${n}`);
  });

  it("1 利用者の上限を越えたら古い物から閉じる", () => {
    const closed: number[] = [];
    const log = { warn() {} };
    for (let i = 0; i < 40; i++) registerRelay("u", () => closed.push(i), log);
    assert.deepEqual(closed, [0, 1, 2, 3, 4, 5, 6, 7]);
  });
});
