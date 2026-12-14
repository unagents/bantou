import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { getTransport, RpcError } from "../../app/tauri/transport";

// 端末系 command の HTTP への写し（設計 3.2 / 5.1）。fetch を注入して、送る先・body・header を確かめる。（input・resize・output は E3a で web の transport から外した）
// SSE の frame が desktop の `session-output` / `session-output-status` event になる所を確かめる。
const g = globalThis as unknown as Record<string, unknown>;
const saved = { fetch: g.fetch, EventSource: g.EventSource, sessionStorage: g.sessionStorage, location: g.location, document: g.document, window: g.window };

interface Call {
  url: string;
  init: RequestInit;
}
let calls: Call[] = [];

class FakeES {
  static CLOSED = 2;
  static all: FakeES[] = [];
  readyState = 1;
  closed = false;
  handlers = new Map<string, ((e: unknown) => void)[]>();
  constructor(public url: string) {
    FakeES.all.push(this);
  }
  addEventListener(t: string, f: (e: unknown) => void) {
    this.handlers.set(t, [...(this.handlers.get(t) ?? []), f]);
  }
  removeEventListener() {}
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(t: string, e: unknown = {}) {
    for (const f of this.handlers.get(t) ?? []) f(e);
  }
}

beforeEach(() => {
  calls = [];
  FakeES.all = [];
  g.fetch = async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true, saved: ["/p/x.png"], errors: [] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  g.EventSource = FakeES;
  g.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.location = { reload() {} };
  g.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
  g.window = { addEventListener() {}, removeEventListener() {} };
});
afterEach(() => {
  Object.assign(g, saved);
});

describe("session_attach_bytes", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  it("body の bytes を画像の Content-Type で /attachments へ POST（x-bantou-session は header に出さない）", async () => {
    const out = await getTransport().invoke<{ saved: string[] }>("session_attach_bytes", undefined, { headers: { "x-bantou-session": "alpha" }, body: png });
    assert.deepEqual(out.saved, ["/p/x.png"]);
    assert.equal(calls[0]!.url, "/api/sessions/alpha/attachments");
    const h = calls[0]!.init.headers as Record<string, string>;
    assert.equal(h["content-type"], "image/png");
    assert.equal(h["x-bantou-session"], undefined);
    assert.equal(calls[0]!.init.body, png);
  });
  it("型は先頭 bytes で決める（jpeg / gif / webp）", async () => {
    const cases: [number[], string][] = [
      [[0xff, 0xd8, 0xff, 0xe0], "image/jpeg"],
      [[0x47, 0x49, 0x46, 0x38, 0x39, 0x61], "image/gif"],
      [[0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], "image/webp"],
    ];
    for (const [bytes, type] of cases) {
      calls = [];
      await getTransport().invoke("session_attach_bytes", undefined, { headers: { "x-bantou-session": "alpha" }, body: new Uint8Array(bytes) });
      assert.equal((calls[0]!.init.headers as Record<string, string>)["content-type"], type);
    }
  });
  it("画像でない bytes は送らず RpcError", async () => {
    await assert.rejects(
      getTransport().invoke("session_attach_bytes", undefined, { headers: { "x-bantou-session": "alpha" }, body: new Uint8Array([1, 2, 3]) }),
      (e) => e instanceof RpcError,
    );
    assert.equal(calls.length, 0);
  });
  it("端末系以外の command に body は付けられない", async () => {
    await assert.rejects(getTransport().invoke("center_get_settings", undefined, { body: png }), (e) => e instanceof RpcError);
    assert.equal(calls.length, 0);
  });
});
