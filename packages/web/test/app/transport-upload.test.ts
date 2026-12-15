import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { getTransport, PART_BYTES } from "../../app/tauri/transport";

const g = globalThis as unknown as Record<string, unknown>;
const saved = { fetch: g.fetch, sessionStorage: g.sessionStorage, location: g.location };
const PNG = (n: number) => {
  const b = new Uint8Array(n);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
};
interface Call { url: string; len: number; type: string }
let calls: Call[] = [];
let handler: (c: Call, init: RequestInit) => Response;
const attach = (n: number, session = "s1") => getTransport().invoke("session_attach_bytes", undefined, { headers: { "x-bantou-session": session }, body: PNG(n) });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  calls = [];
  g.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.location = { reload() {} };
  g.fetch = async (url: string, init: RequestInit) => {
    const body = init.body as Uint8Array | string;
    const c = { url, len: typeof body === "string" ? body.length : body.length, type: (init.headers as Record<string, string>)["content-type"] ?? "" };
    calls.push(c);
    return handler(c, init);
  };
});
afterEach(() => Object.assign(g, saved));

describe("画像の分割送信", () => {
  it("192KiB 以下は今までどおり 1 回", async () => {
    handler = () => json(200, { saved: ["/a.png"], errors: [] });
    await attach(PART_BYTES);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "/api/sessions/s1/attachments");
  });

  it("越えたら部分に分け、全部 192KiB 以下で、番号が抜け・重なり無く、始めた session に送る", async () => {
    const size = PART_BYTES * 7 + 5;
    let inflight = 0;
    let peak = 0;
    g.fetch = async (url: string, init: RequestInit) => {
      const body = init.body as Uint8Array | string;
      calls.push({ url, len: body.length, type: "" });
      if (url.endsWith("/uploads")) return json(200, { id: "abc", partSize: PART_BYTES, count: 8 });
      inflight++;
      peak = Math.max(peak, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight--;
      return url.endsWith("/parts/7") ? json(200, { saved: ["/a.png"], errors: [] }) : json(200, { received: 1, count: 8 });
    };
    const r = (await attach(size)) as { saved: string[] };
    assert.deepEqual(r.saved, ["/a.png"]);
    const parts = calls.filter((c) => c.url.includes("/parts/"));
    assert.deepEqual(parts.map((c) => Number(c.url.split("/").pop())).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.ok(parts.every((c) => c.len <= PART_BYTES && c.url.startsWith("/api/sessions/s1/attachments/uploads/abc/parts/")));
    assert.equal(parts.reduce((a, c) => a + c.len, 0), size);
    assert.ok(peak <= 3 && peak >= 2, `同時 ${peak}`);
  });

  it("失敗した部分は 2 回までやり直し、3 回目の失敗で理由つきで落ちる", async () => {
    let tries = 0;
    g.fetch = async (url: string, init: RequestInit) => {
      if (url.endsWith("/uploads")) return json(200, { id: "abc", partSize: PART_BYTES, count: 2 });
      void init;
      tries++;
      return new Response("<html>bad</html>", { status: 502 });
    };
    await assert.rejects(attach(PART_BYTES + 10), /画像を送れなかった（HTTP 502）。もう一度付けてください/);
    assert.ok(tries >= 3 && tries <= 6);
  });
});

describe("画像の失敗の文", () => {
  const fail = (status: number, body: unknown) => {
    handler = () => (body === undefined ? new Response("", { status }) : json(status, body));
    return attach(100);
  };
  it("error / data.error / center の errors を読む", async () => {
    await assert.rejects(fail(415, { error: "画像の型が違う" }), /^画像の型が違う$/);
    await assert.rejects(fail(415, { statusCode: 415, data: { error: "画像の型が違う" } }), /^画像の型が違う$/);
    await assert.rejects(fail(502, { statusCode: 502, data: { saved: [], errors: ["disk full"] } }), /^disk full$/);
  });
  it("理由が無い 413・502・504 は番号つきの定型", async () => {
    for (const s of [413, 502, 504]) await assert.rejects(fail(s, undefined), new RegExp(`^画像を送れなかった（HTTP ${s}）。もう一度付けてください$`));
  });
  it("256KiB を越える文の発言を中継が断った 413 は「文が長すぎる」と言う（理由の文が無い時）", async () => {
    handler = (c) => (c.len > 256 * 1024 ? new Response("", { status: 413 }) : json(200, {}));
    await assert.rejects(getTransport().invoke("some_cmd", { text: "a".repeat(300 * 1024) }), /^文が長すぎて送れなかった/);
  });
  it("画像以外の失敗の文は変えない", async () => {
    handler = () => new Response("", { status: 502 });
    await assert.rejects(getTransport().invoke("some_cmd", {}), /^HTTP 502$/);
  });
});
