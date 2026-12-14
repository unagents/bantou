// subscription の購読が切断で外れ、読み手の来ない buffer が伸び続けない事の test。
// node（npm test）と bun（npm run test:bun。本番の center は bun で固めた実行 file）の両方で流す。
// bun では、client が切った後に response の 'drain' が出ず、@whatwg-node/server の pump が止まって購読が外れなかった（RSS 1.7GB）。
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { CORE_QUEUE_MAX_BYTES, createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import { parseConfig } from "../src/config.js";
import { createGraphqlHandler } from "../src/graphql/server.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { listen, subscriptionResolvers, TERMINAL_BUFFER_MAX_CHARS } from "../src/graphql/resolvers/subscription.js";

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

/** GC の後の heap の使用量（bun は bun:jsc の heapStats、node は heapUsed）。 */
async function heapBytes(): Promise<number> {
  const g = globalThis as { Bun?: { gc(force: boolean): void }; gc?: () => void };
  g.Bun?.gc(true);
  g.gc?.();
  await new Promise((r) => setTimeout(r, 20));
  g.Bun?.gc(true);
  g.gc?.();
  if (isBun) {
    const jsc = (await import("bun:jsc" as string)) as { heapStats(): { heapSize: number } };
    return jsc.heapStats().heapSize;
  }
  return process.memoryUsage().heapUsed;
}

/** core の購読の数を数えられる core と、GraphQL の handler だけを node:http に載せる（認証は無し）。 */
async function boot() {
  const core = createCore();
  const active = { core: 0 };
  const orig = core.subscribe.bind(core);
  core.subscribe = (name, after, l) => {
    const un = orig(name, after, l);
    if (!un) return un;
    active.core++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        active.core--;
      }
      un();
    };
  };
  const services = { config: parseConfig({}, "/nonexistent/c.json"), core, events: createEventHub(), log: () => {} } as unknown as GraphqlServices;
  const handler = createGraphqlHandler(services, () => {});
  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  return { core, active, port, close, services };
}

/** terminalOutput を SSE で張り、最初の event（reset）を受けたら socket ごと切る（desktop の画面を閉じた時の形）。 */
function openAndDrop(port: number, session: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ query: `subscription{terminalOutput(session:"${session}"){type id data}}` });
    const req = http.request(
      { host: "127.0.0.1", port, path: "/graphql", method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", "content-length": Buffer.byteLength(body) } },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(String(res.headers["content-type"]), /text\/event-stream/);
        let buf = "";
        res.on("data", (d) => {
          buf += d;
          if (buf.includes("event: next")) {
            req.destroy();
            resolve();
          }
        });
        res.on("error", () => {});
      },
    );
    req.on("error", (e) => {
      if (!req.destroyed) reject(e);
    });
    req.end(body);
  });
}

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`待っても成り立たない: ${what}`);
}

test("listen: 読み手の来ないまま上限（件数）を超えたら buffer を空にして購読を終える", async () => {
  let emit!: (v: number) => void;
  let released = 0;
  const it = listen<number>(
    (e) => {
      emit = e;
      return () => void released++;
    },
    { maxItems: 3 },
  );
  emit(1);
  emit(2);
  emit(3);
  assert.equal(released, 0);
  emit(4);
  assert.equal(released, 1);
  assert.deepEqual(await it.next(), { value: undefined, done: true });
  emit(5); // 終わった後に届いても積まない
  assert.deepEqual(await it.next(), { value: undefined, done: true });
  assert.equal(released, 1);
});

test("listen: attach の中で同期で届いた分（積んである分の再生）は上限に数えない。読まれた分は空きに戻る", async () => {
  let emit!: (v: string) => void;
  let released = 0;
  const it = listen<string>(
    (e) => {
      emit = e;
      for (let i = 0; i < 10; i++) e("r".repeat(10)); // 再生: 10 件・100 文字（上限より多い）
      return () => void released++;
    },
    { maxItems: 2, maxSize: 25, sizeOf: (v) => v.length },
  );
  emit("ab");
  emit("cd");
  assert.equal(released, 0);
  for (let i = 0; i < 10; i++) assert.equal((await it.next()).value, "r".repeat(10));
  assert.equal((await it.next()).value, "ab");
  assert.equal((await it.next()).value, "cd");
  // 量の上限: 25 文字を超えたら終える
  emit("x".repeat(20));
  assert.equal(released, 0);
  emit("y".repeat(10));
  assert.equal(released, 1);
  assert.deepEqual(await it.next(), { value: undefined, done: true });
});

test("graphql handler: handler の外へ投げられた error は error.status があればそれ、無ければ 500", async () => {
  const services = { config: parseConfig({}, "/nonexistent/c.json"), core: createCore(), events: createEventHub(), log: () => {} } as unknown as GraphqlServices;
  const handler = createGraphqlHandler(services, () => {});
  const server = http.createServer((req, res) => {
    // yoga が req を読む所で投げさせる（status 付き / 無し）
    const status = req.url === "/with-status" ? 413 : undefined;
    const boom = Object.assign(new Error("boom"), status ? { status } : {});
    const bad = new Proxy(req, {
      get(t, p, r) {
        if (p === "method" || p === "url" || p === "headers") throw boom;
        return Reflect.get(t, p, r);
      },
    });
    void handler(bad, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const get = (path: string) =>
      new Promise<number>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        }).on("error", reject);
      });
    assert.equal(await get("/with-status"), 413);
    assert.equal(await get("/no-status"), 500);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
