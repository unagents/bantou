import assert from "node:assert/strict";
import { test } from "node:test";
import { createBrokerVersion } from "../../../../server/utils/bantou/broker-version";

const mkFetch = (versions: Record<string, string | Error>, calls: string[]) =>
  (async (url: string) => {
    calls.push(url);
    const v = versions[url];
    if (v === undefined || v instanceof Error) throw v ?? new Error("down");
    return { ok: true, json: async () => ({ version: v }) } as unknown as Response;
  }) as unknown as typeof fetch;

test("client の log の broker=URL から health を読んで版を返す", async () => {
  const calls: string[] = [];
  const b = createBrokerVersion({ fetch: mkFetch({ "http://127.0.0.1:7000/health": "0.14.3" }, calls) });
  b.noteLog("v0.10.0 host=h broker=http://127.0.0.1:7000 (local, via env)");
  assert.equal(await b.version(), "0.14.3");
  assert.deepEqual(calls, ["http://127.0.0.1:7000/health"]);
});

test("つなぎ先が変わったら（再接続の log）取り直す", async () => {
  const calls: string[] = [];
  const b = createBrokerVersion({ fetch: mkFetch({ "http://a:1/health": "0.10.0", "http://b:2/health": "0.14.3" }, calls) });
  b.noteLog("broker=http://a:1 (remote, via config)");
  assert.equal(await b.version(), "0.10.0");
  b.noteLog("broker=http://b:2 (local, via env) — was http://a:1");
  assert.equal(await b.version(), "0.14.3");
});

test("url が分からない・health が取れない時は undefined", async () => {
  const b = createBrokerVersion({ fetch: mkFetch({}, []) });
  assert.equal(await b.version(), undefined);
  b.noteLog("broker=http://a:1 (local, via env)");
  assert.equal(await b.version(), undefined);
});
