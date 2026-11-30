import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createChannelFetch, type ChannelFetchHost, type FetchEvent } from "../api/channel-fetch";
import { createGraphqlClient } from "../api/graphql-client";

/** A host app whose answer to each request is scripted by the test. */
function fakeHost(script: (id: number, body: string, accept: string, emit: (e: FetchEvent) => void) => void | Promise<void>) {
  const started: { id: number; body: string; accept: string }[] = [];
  const cancelled: number[] = [];
  const host: ChannelFetchHost = {
    start: async (id, body, accept, onEvent) => {
      started.push({ id, body, accept });
      await script(id, body, accept, onEvent);
    },
    cancel: (id) => void cancelled.push(id),
  };
  return { host, started, cancelled };
}

const json = (emit: (e: FetchEvent) => void, text: string, status = 200) => {
  emit({ kind: "head", status, contentType: "application/json" });
  emit({ kind: "chunk", text });
  emit({ kind: "end" });
};
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** The webview's own `fetch` must never be used for a host-app target: fail loudly if it is. */
function withForbiddenGlobalFetch<T>(f: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error("the webview's fetch was used"))) as never;
  return f().finally(() => (globalThis.fetch = real));
}

describe("a remote center that is plain http and not loopback", () => {
  const remote = { url: "center://graphql", fetch: undefined as typeof fetch | undefined };

  test("a query goes through the host app, never the webview's fetch", async () => {
    const f = fakeHost((_id, _body, _accept, emit) => json(emit, '{"data":{"sessions":[{"name":"あ"}]}}'));
    remote.fetch = createChannelFetch(f.host);
    const c = createGraphqlClient({ target: async () => remote });
    const r = await withForbiddenGlobalFetch(() => c.request<{ sessions: { name: string }[] }>("{ sessions { name } }", { a: 1 }));
    assert.deepEqual(r, { sessions: [{ name: "あ" }] });
    assert.equal(f.started.length, 1);
    assert.deepEqual(JSON.parse(f.started[0]!.body), { query: "{ sessions { name } }", variables: { a: 1 } });
    assert.equal(f.started[0]!.accept, "application/json");
  });

  test("a mutation's GraphQL error and an HTTP error are the same readable errors as before", async () => {
    const f = fakeHost((_id, body, _a, emit) =>
      body.includes("mutation") ? json(emit, '{"errors":[{"message":"作業中なので眠らせない","extensions":{"code":"OPERATION_FAILED"}}]}') : json(emit, "no", 401),
    );
    const c = createGraphqlClient({ target: async () => ({ url: "x", fetch: createChannelFetch(f.host) }) });
    assert.equal(String(await c.request("mutation { x }").catch((e) => e)), "作業中なので眠らせない");
    assert.equal(String(await c.request("{ a }").catch((e) => e)), "HTTP 401");
  });

  test("a subscription streams SSE frames through the host app, frames split across chunks", async () => {
    const frame = new TextEncoder().encode('event: next\ndata: {"data":{"n":"あい"}}\n\n');
    const text = new TextDecoder().decode(frame);
    const f = fakeHost(async (_id, _b, _a, emit) => {
      emit({ kind: "head", status: 200, contentType: "text/event-stream" });
      emit({ kind: "chunk", text: text.slice(0, 20) });
      await wait();
      emit({ kind: "chunk", text: text.slice(20) });
      await wait(30);
    });
    const got: unknown[] = [];
    const opened: boolean[] = [];
    const c = createGraphqlClient({ target: async () => ({ url: "x", fetch: createChannelFetch(f.host) }), reconnectDelayMs: () => 100000 });
    const stop = await withForbiddenGlobalFetch(async () => {
      const stop = c.subscribe<{ n: string }>("subscription { n }", () => ({}), { onNext: (d) => got.push(d), onOpen: (r) => opened.push(r) });
      await wait(60);
      return stop;
    });
    stop();
    assert.deepEqual(got, [{ n: "あい" }]);
    assert.deepEqual(opened, [false]);
    assert.equal(f.started[0]!.accept, "text/event-stream");
  });

  test("a redirect answer means login is needed (a constructed Response cannot be `opaqueredirect`)", async () => {
    const f = fakeHost((_i, _b, _a, emit) => {
      emit({ kind: "head", status: 302, contentType: "" });
      emit({ kind: "end" });
    });
    const c = createGraphqlClient({ target: async () => ({ url: "x", fetch: createChannelFetch(f.host) }) });
    assert.equal(String(await c.request("{ a }").catch((e) => e)), "ログインが必要");
    const states: string[] = [];
    const stop = c.subscribe("subscription { a }", () => ({}), { onNext: () => {}, onStatus: (s, m) => states.push(`${s}:${m}`) });
    await wait(20);
    stop();
    assert.deepEqual(states, ["rejected:ログインが必要"]);
  });

  test("a failure from the host app is `つながらない`; one after the head breaks the stream", async () => {
    const down = fakeHost((_i, _b, _a, emit) => emit({ kind: "failed", message: "http://100.127.175.16:7910/graphql に接続できない: timed out" }));
    const c = createGraphqlClient({ target: async () => ({ url: "x", fetch: createChannelFetch(down.host) }) });
    assert.match(String(await c.request("{ a }").catch((e) => e)), /^つながらない: .*接続できない/);

    const broke = fakeHost((_i, _b, _a, emit) => {
      emit({ kind: "head", status: 200, contentType: "text/event-stream" });
      emit({ kind: "failed", message: "応答の読み取りに失敗" });
    });
    const states: string[] = [];
    const c2 = createGraphqlClient({ target: async () => ({ url: "x", fetch: createChannelFetch(broke.host) }), reconnectDelayMs: () => 100000 });
    const stop = c2.subscribe("subscription { a }", () => ({}), { onNext: () => {}, onStatus: (s) => states.push(s) });
    await wait(20);
    stop();
    assert.deepEqual(states, ["retrying"]);
  });

  test("a command that rejects (no such command, no target) rejects the request readably", async () => {
    const host: ChannelFetchHost = { start: () => Promise.reject(new Error("接続先が無い")), cancel: () => {} };
    const c = createGraphqlClient({ target: async () => ({ url: "x", fetch: createChannelFetch(host) }) });
    assert.equal(String(await c.request("{ a }").catch((e) => e)), "つながらない: 接続先が無い");
  });
});

describe("stopping", () => {
  test("aborting the signal stops the host's request and ends the stream", async () => {
    const f = fakeHost(async (_i, _b, _a, emit) => {
      emit({ kind: "head", status: 200, contentType: "text/event-stream" });
      await wait(200);
    });
    const ac = new AbortController();
    const res = await createChannelFetch(f.host)("x", { method: "POST", body: "{}", signal: ac.signal });
    const reader = res.body!.getReader();
    const pending = reader.read().catch((e) => e);
    ac.abort();
    const err = (await pending) as Error;
    assert.equal(err.name, "AbortError");
    assert.deepEqual(f.cancelled, [f.started[0]!.id]);
  });

  test("abort before the head rejects with AbortError; an already-aborted signal never starts", async () => {
    const f = fakeHost(async () => {
      await wait(200);
    });
    const ac = new AbortController();
    const p = createChannelFetch(f.host)("x", { body: "{}", signal: ac.signal }).catch((e) => e);
    ac.abort();
    assert.equal(((await p) as Error).name, "AbortError");
    assert.equal(f.cancelled.length, 1);
    const again = await createChannelFetch(f.host)("x", { body: "{}", signal: ac.signal }).catch((e) => e);
    assert.equal((again as Error).name, "AbortError");
    assert.equal(f.started.length, 1);
  });

  test("cancelling the body stream stops the request; a finished one is not cancelled again", async () => {
    const f = fakeHost(async (_i, _b, _a, emit) => {
      emit({ kind: "head", status: 200, contentType: "text/event-stream" });
      await wait(200);
    });
    const res = await createChannelFetch(f.host)("x", { body: "{}" });
    await res.body!.cancel();
    assert.equal(f.cancelled.length, 1);

    const done = fakeHost((_i, _b, _a, emit) => json(emit, "{}"));
    const r2 = await createChannelFetch(done.host)("x", { body: "{}" });
    await r2.text();
    await r2.body!.cancel().catch(() => undefined);
    assert.equal(done.cancelled.length, 0);
  });

  test("a no-body status (204) is a Response without a body", async () => {
    const f = fakeHost((_i, _b, _a, emit) => {
      emit({ kind: "head", status: 204, contentType: "" });
      emit({ kind: "end" });
    });
    const res = await createChannelFetch(f.host)("x", { body: "{}" });
    assert.equal(res.status, 204);
    assert.equal(await res.text(), "");
  });
});

describe("the target's own fetch", () => {
  test("is used instead of the global one, and a target without it still uses the global one", async () => {
    let used = "";
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      used = "global";
      return new Response('{"data":{"a":1}}', { headers: { "content-type": "application/json" } });
    }) as never;
    try {
      const own = (async () => {
        used = "target";
        return new Response('{"data":{"a":1}}', { headers: { "content-type": "application/json" } });
      }) as never;
      await createGraphqlClient({ target: async () => ({ url: "x", fetch: own }) }).request("{a}");
      assert.equal(used, "target");
      await createGraphqlClient({ target: async () => ({ url: "x" }) }).request("{a}");
      assert.equal(used, "global");
    } finally {
      globalThis.fetch = real;
    }
  });
});
