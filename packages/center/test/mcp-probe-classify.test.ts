// 接続の失敗の分類（src/mcp-probe.ts の classify）を、error の形だけで確かめる。
// node の fetch は接続の失敗を TypeError("fetch failed") で、bun の fetch は code つきの Error で投げる（bun 1.3.13 で実測した形）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "../src/mcp-probe.js";

class FakeHttpError extends Error {
  code?: number;
  constructor(code?: number) { super("http"); this.code = code; }
}
class FakeMcpError extends Error {
  code?: number;
  constructor(code?: number) { super("mcp"); this.code = code; }
}
const kind = (e: unknown) => classify(e, FakeHttpError as never, FakeMcpError as never).kind;
const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

test("classify: node の fetch の接続の失敗（TypeError fetch failed）は unreachable", () => {
  assert.equal(kind(new TypeError("fetch failed")), "unreachable");
  assert.equal(kind(new TypeError("fetch failed", { cause: withCode("read ECONNRESET", "ECONNRESET") })), "unreachable");
});

test("classify: bun の fetch の接続の失敗（code ConnectionRefused・ECONNRESET の Error）は unreachable", () => {
  assert.equal(kind(withCode("Unable to connect. Is the computer able to access the url?", "ConnectionRefused")), "unreachable");
  assert.equal(kind(withCode("The socket connection was closed unexpectedly.", "ECONNRESET")), "unreachable");
});

test("classify: 実測していない code・name の違う error・Error でない値は protocol のまま", () => {
  assert.equal(kind(withCode("other", "ENOTFOUND")), "protocol");
  assert.equal(kind(new Error("plain")), "protocol");
  assert.equal(kind(Object.assign(new TypeError("other"), { code: "ConnectionRefused" })), "protocol");
  assert.equal(kind(Object.assign(new RangeError("other"), { code: "ECONNRESET" })), "protocol");
  assert.equal(kind({ name: "Error", code: "ConnectionRefused" }), "protocol");
  assert.equal(kind("ConnectionRefused"), "protocol");
});

test("classify: 既存の分岐（HTTP の status・MCP の code・UnauthorizedError）は変わらない", () => {
  assert.deepEqual(classify(new FakeHttpError(401), FakeHttpError as never, FakeMcpError as never), { kind: "auth", httpStatus: 401 });
  assert.deepEqual(classify(new FakeHttpError(404), FakeHttpError as never, FakeMcpError as never), { kind: "not-found", httpStatus: 404 });
  assert.deepEqual(classify(new FakeHttpError(503), FakeHttpError as never, FakeMcpError as never), { kind: "unreachable", httpStatus: 503 });
  assert.deepEqual(classify(new FakeHttpError(400), FakeHttpError as never, FakeMcpError as never), { kind: "protocol", httpStatus: 400 });
  assert.equal(kind(new FakeMcpError(-32001)), "timeout");
  assert.equal(kind(new FakeMcpError(-32000)), "unreachable");
  assert.equal(kind(new FakeMcpError(-32600)), "protocol");
  const unauthorized = new Error("unauthorized");
  unauthorized.name = "UnauthorizedError";
  assert.deepEqual(classify(unauthorized, FakeHttpError as never, FakeMcpError as never), { kind: "auth", httpStatus: 401 });
});
