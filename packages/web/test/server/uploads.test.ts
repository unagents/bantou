import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PART_MAX_BYTES, UPLOAD_MAX_BYTES, UPLOAD_MAX_PER_OWNER, UPLOAD_TTL_MS, UploadError, UploadStore } from "../../server/utils/terminal/uploads";

const P = 1000;
const fin = async (_t: string, b: Buffer) => b.length;
const refused = (status: number) => (e: unknown) => e instanceof UploadError && e.status === status;

function mk(now = { t: 0 }) {
  return { now, s: new UploadStore(() => now.t) };
}

describe("UploadStore", () => {
  it("部分が揃うと順序によらず 1 つにして 1 回だけ渡す", async () => {
    const { s } = mk();
    const u = s.begin("a", "x", { type: "image/png", size: 2500, partSize: P });
    assert.equal(u.count, 3);
    const whole = Buffer.from(Array.from({ length: 2500 }, (_, i) => i % 251));
    let calls = 0;
    let got: Buffer | undefined;
    const f = async (_t: string, b: Buffer) => {
      calls++;
      got = b;
      return "ok";
    };
    const part = (i: number) => whole.subarray(i * P, Math.min(2500, (i + 1) * P));
    assert.deepEqual(await s.put("a", "x", u.id, 2, part(2), f), { done: false, received: 1, count: 3 });
    assert.deepEqual(await s.put("a", "x", u.id, 0, part(0), f), { done: false, received: 2, count: 3 });
    assert.deepEqual(await s.put("a", "x", u.id, 0, part(0), f), { done: false, received: 2, count: 3 }); // 同じ部分の 2 回目
    const r = await s.put("a", "x", u.id, 1, part(1), f);
    assert.deepEqual(r, { done: true, value: "ok" });
    assert.deepEqual(got, whole);
    // 揃った後の再送は同じ結果で、送信は増えない
    assert.deepEqual(await s.put("a", "x", u.id, 1, part(1), f), { done: true, value: "ok" });
    assert.equal(calls, 1);
  });

  it("番号・大きさの不一致は断る（抜け・越え・短い・長い）", async () => {
    const { s } = mk();
    const u = s.begin("a", "x", { type: "image/png", size: 2500, partSize: P });
    await assert.rejects(s.put("a", "x", u.id, 3, Buffer.alloc(P), fin), refused(400));
    await assert.rejects(s.put("a", "x", u.id, -1, Buffer.alloc(P), fin), refused(400));
    await assert.rejects(s.put("a", "x", u.id, 0, Buffer.alloc(P - 1), fin), refused(400));
    await assert.rejects(s.put("a", "x", u.id, 0, Buffer.alloc(P + 1), fin), refused(400));
    await assert.rejects(s.put("a", "x", u.id, 2, Buffer.alloc(P), fin), refused(400)); // 最後は 500 のはず
    // 抜けのまま（部分 1 が無い）は完了しない
    await s.put("a", "x", u.id, 0, Buffer.alloc(P), fin);
    assert.deepEqual(await s.put("a", "x", u.id, 2, Buffer.alloc(500), fin), { done: false, received: 2, count: 3 });
  });

  it("begin の検査（大きさ・部分の大きさ・型）", () => {
    const { s } = mk();
    const b = (x: object) => () => s.begin("a", "x", { type: "image/png", size: 10, partSize: P, ...x });
    assert.throws(b({ size: 0 }), refused(400));
    assert.throws(b({ size: UPLOAD_MAX_BYTES + 1 }), refused(413));
    assert.throws(b({ partSize: PART_MAX_BYTES + 1 }), refused(400));
    assert.throws(b({ partSize: 0 }), refused(400));
    assert.throws(b({ size: 1.5 }), refused(400));
    assert.throws(b({ type: 1 }), refused(400));
    assert.doesNotThrow(b({ size: UPLOAD_MAX_BYTES, partSize: PART_MAX_BYTES }));
  });

  it("別の利用者・別の session は 404、id は推測できない長さ", async () => {
    const { s } = mk();
    const u = s.begin("a", "x", { type: "image/png", size: 10, partSize: P });
    assert.ok(u.id.length >= 30);
    assert.notEqual(u.id, s.begin("a", "x", { type: "image/png", size: 10, partSize: P }).id);
    await assert.rejects(s.put("b", "x", u.id, 0, Buffer.alloc(10), fin), refused(404));
    await assert.rejects(s.put("a", "y", u.id, 0, Buffer.alloc(10), fin), refused(404));
    await assert.rejects(s.put("a", "x", "nope", 0, Buffer.alloc(10), fin), refused(404));
  });

  it("5 分で捨てる", async () => {
    const { s, now } = mk();
    const u = s.begin("a", "x", { type: "image/png", size: 10, partSize: P });
    now.t = UPLOAD_TTL_MS - 1;
    assert.equal(s.active, 1);
    now.t = UPLOAD_TTL_MS;
    await assert.rejects(s.put("a", "x", u.id, 0, Buffer.alloc(10), fin), refused(404));
    assert.equal(s.active, 0);
  });

  it("1 利用者 3 件・全体 100MB の上限", () => {
    const { s } = mk();
    for (let i = 0; i < UPLOAD_MAX_PER_OWNER; i++) s.begin("a", "x", { type: "image/png", size: 10, partSize: P });
    assert.throws(() => s.begin("a", "x", { type: "image/png", size: 10, partSize: P }), refused(429));
    const t = mk().s;
    for (const o of ["1", "2", "3", "4", "5"]) t.begin(o, "x", { type: "image/png", size: UPLOAD_MAX_BYTES, partSize: PART_MAX_BYTES });
    assert.throws(() => t.begin("6", "x", { type: "image/png", size: UPLOAD_MAX_BYTES, partSize: PART_MAX_BYTES }), refused(503));
  });

  it("center への送信の失敗は結果を持たず upload を捨てる（再送は同じ失敗を受け取り続けない）", async () => {
    const { s } = mk();
    const u = s.begin("a", "x", { type: "image/png", size: 10, partSize: P });
    let calls = 0;
    const bad = async () => {
      calls++;
      throw new Error("boom");
    };
    await assert.rejects(s.put("a", "x", u.id, 0, Buffer.alloc(10), bad), /boom/);
    assert.equal(s.active, 0);
    await assert.rejects(s.put("a", "x", u.id, 0, Buffer.alloc(10), bad), refused(404));
    assert.equal(calls, 1);
  });

  it("center の返事を待っている間は期限が過ぎても捨てない", async () => {
    const { s, now } = mk();
    const u = s.begin("a", "x", { type: "image/png", size: 10, partSize: P });
    let release!: (v: string) => void;
    const slow = () => new Promise<string>((r) => (release = r));
    const p = s.put("a", "x", u.id, 0, Buffer.alloc(10), slow);
    now.t = UPLOAD_TTL_MS + 1000;
    assert.equal(s.active, 1);
    release("ok");
    assert.deepEqual(await p, { done: true, value: "ok" });
  });
});
