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

test("subscription terminalOutput: SSE を張っては切る事を 50 回繰り返しても購読が残らず、後から積んだ出力で heap が伸びない", async () => {
  const { core, active, port, close } = await boot();
  try {
    core.register("t");
    const before = await heapBytes();
    for (let i = 0; i < 50; i++) await openAndDrop(port, "t");
    await until(() => active.core === 0, "切断で購読が外れる");
    // 外れていなければ、50 の購読がそれぞれ 2000 × 4KB を base64 で積む（約 540MB）
    const data = Buffer.alloc(4096, 0x61);
    for (let i = 0; i < 2000; i++) {
      core.push("t", data);
      if (i % 100 === 0) await new Promise((r) => setImmediate(r));
    }
    assert.equal(active.core, 0);
    const grown = (await heapBytes()) - before;
    // core 自身が積む分（上限 CORE_QUEUE_MAX_BYTES）と余裕を許す
    assert.ok(grown < CORE_QUEUE_MAX_BYTES + 48 * 1024 * 1024, `heap が ${(grown / 1024 / 1024).toFixed(1)}MB 伸びた`);
  } finally {
    close();
  }
});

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

test("subscription terminalOutput: 読まれないまま上限を超えたら購読を終え、after で続きから張り直せる", async () => {
  const core = createCore();
  core.register("t");
  const services = { core } as unknown as GraphqlServices;
  const ctx = { services } as unknown as GraphqlContext;
  const sub = subscriptionResolvers.terminalOutput.subscribe;
  type Ev = { type: string; id: number | null; data: string | null };
  const it = (await sub(undefined, { session: "t" }, ctx))[Symbol.asyncIterator]() as AsyncIterator<Ev>;
  assert.equal((await it.next()).value.type, "reset");
  core.push("t", Buffer.from("first"));
  const first = (await it.next()).value;
  assert.equal(first.type, "output");
  // 読まずに積む: 64KB の chunk（base64 で約 87K 文字）を上限を超えるまで
  const chunk = Buffer.alloc(64 * 1024, 0x62);
  const need = Math.ceil(TERMINAL_BUFFER_MAX_CHARS / Math.ceil((chunk.length * 4) / 3)) + 1;
  for (let i = 0; i < need; i++) core.push("t", chunk);
  assert.deepEqual(await it.next(), { value: undefined, done: true });
  // 張り直し（client は最後に受けた id を after に付ける）: core に続きが残っていれば reset 無しで続きから、残っていなければ reset から
  const again = (await sub(undefined, { session: "t", after: first.id }, ctx))[Symbol.asyncIterator]() as AsyncIterator<Ev>;
  const head = (await again.next()).value;
  if (head.type === "reset") {
    assert.equal((await again.next()).value.type, "output");
  } else {
    assert.equal(head.type, "output");
    assert.equal(head.id, first.id! + 1);
  }
  await again.return?.();
});

test("subscription terminalOutput: 細かい chunk が件数の上限（1 万）を超えて積まれても終えない（量の上限だけ）", async () => {
  const core = createCore();
  core.register("t");
  const services = { core } as unknown as GraphqlServices;
  const ctx = { services } as unknown as GraphqlContext;
  const it = (await subscriptionResolvers.terminalOutput.subscribe(undefined, { session: "t" }, ctx))[Symbol.asyncIterator]() as AsyncIterator<{ type: string }>;
  assert.equal((await it.next()).value.type, "reset");
  // 1 byte の chunk を 2 万件（件数は LISTEN_MAX_ITEMS の 2 倍、量は上限よりずっと小さい）読まずに積む
  for (let i = 0; i < 20_000; i++) core.push("t", Buffer.from("a"));
  let outputs = 0;
  for (let i = 0; i < 20_000; i++) {
    const r = await it.next();
    assert.equal(r.done, false, `${i} 件目で購読が終わった`);
    assert.equal(r.value.type, "output");
    outputs++;
  }
  assert.equal(outputs, 20_000);
  await it.return?.();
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
