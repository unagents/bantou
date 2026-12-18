import assert from "node:assert/strict";
import test from "node:test";
import { encodeJaiJsonl, JaiJsonlDecoder, JaiJsonlError } from "../src/agents/jai/jsonl.js";

const codeIs = (code: string) => (err: unknown): boolean => err instanceof JaiJsonlError && err.code === code;

test("JSONL: 複数 frame と文字列中の改行を往復する", () => {
  const values = [{ type: "delta", text: "日本語\n応答" }, { type: "done", id: "r1" }];
  const d = new JaiJsonlDecoder();
  assert.deepEqual(d.push(Buffer.concat(values.map((v) => encodeJaiJsonl(v)))), values);
  d.finish();
});

test("JSONL: UTF-8 を含め全 byte 境界で分割しても同じ値になる", () => {
  const value = { text: "あいう😀", id: "one" };
  const frame = encodeJaiJsonl(value);
  for (let i = 0; i <= frame.length; i++) {
    const d = new JaiJsonlDecoder();
    assert.deepEqual([...d.push(frame.subarray(0, i)), ...d.push(frame.subarray(i))], [value]);
    d.finish();
  }
  const d = new JaiJsonlDecoder();
  assert.deepEqual([...frame].flatMap((b) => d.push(Uint8Array.of(b))), [value]);
  d.finish();
});

test("JSONL: CRLF と空 chunk を受ける", () => {
  const d = new JaiJsonlDecoder();
  assert.deepEqual(d.push(Buffer.alloc(0)), []);
  assert.deepEqual(d.push(Buffer.from("{}\r\n")), [{}]);
  d.finish();
});

test("JSONL: byte 上限ちょうどは通し、分割された超過も拒否する", () => {
  const value = { text: "日本語" };
  const frame = encodeJaiJsonl(value);
  const limit = frame.length - 1;
  assert.deepEqual(new JaiJsonlDecoder(limit).push(frame), [value]);
  assert.deepEqual(encodeJaiJsonl(value, limit), frame);
  assert.throws(() => encodeJaiJsonl(value, limit - 1), codeIs("frame_too_large"));
  const d = new JaiJsonlDecoder(3);
  assert.deepEqual(d.push(Buffer.from("{  ")), []);
  assert.throws(() => d.push(Buffer.from("}")), codeIs("frame_too_large"));
  assert.throws(() => d.push(Buffer.from("\n")), codeIs("closed"));
});

test("JSONL: JSON 以外の stdout・空行・object 以外を拒否する", () => {
  for (const text of ["diagnostic\n", "\n", "{broken}\n"]) {
    assert.throws(() => new JaiJsonlDecoder().push(Buffer.from(text)), codeIs("invalid_json"));
  }
  for (const text of ["null\n", "[]\n", "1\n", '"text"\n']) {
    assert.throws(() => new JaiJsonlDecoder().push(Buffer.from(text)), codeIs("invalid_object"));
  }
});

test("JSONL: 不正 UTF-8 を置換文字として受け入れない", () => {
  const frame = Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xff]), Buffer.from('"}\n')]);
  assert.throws(() => new JaiJsonlDecoder().push(frame), codeIs("invalid_utf8"));
});

test("JSONL: 途中 EOF と終了後の入力を拒否する。空 stream は終了できる", () => {
  const partial = new JaiJsonlDecoder();
  partial.push(Buffer.from("{}"));
  assert.throws(() => partial.finish(), codeIs("incomplete_frame"));
  assert.throws(() => partial.push(Buffer.from("\n")), codeIs("closed"));
  const empty = new JaiJsonlDecoder();
  empty.finish();
  assert.throws(() => empty.push(Buffer.alloc(0)), codeIs("closed"));
  assert.throws(() => empty.finish(), codeIs("closed"));
});

test("JSONL: 不正入力・serialization error の秘密値を error に含めない", () => {
  const secret = "SECRET_SENTINEL_DO_NOT_LOG";
  assert.throws(() => new JaiJsonlDecoder().push(Buffer.from(`${secret}\n`)), (e: unknown) => {
    assert.ok(e instanceof JaiJsonlError);
    assert.equal(e.message.includes(secret), false);
    assert.equal("cause" in e, false);
    return true;
  });
  assert.throws(() => encodeJaiJsonl({ toJSON() { throw new Error(secret); } }), (e: unknown) => {
    assert.ok(e instanceof JaiJsonlError);
    assert.equal(e.message.includes(secret), false);
    assert.equal("cause" in e, false);
    return true;
  });
  assert.throws(() => encodeJaiJsonl({ toJSON: () => null }), codeIs("invalid_object"));
});

test("JSONL: 不正な上限は拒否する", () => {
  for (const limit of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => new JaiJsonlDecoder(limit), RangeError);
    assert.throws(() => encodeJaiJsonl({}, limit), RangeError);
  }
});
