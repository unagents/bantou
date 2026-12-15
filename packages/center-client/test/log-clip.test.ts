// A response body in a log line: secrets masked first, then at most 200 chars, with the total when cut.

import assert from "node:assert/strict";
import { test } from "node:test";
import { clipBody as clipMcp, scrub } from "../src/mcp.ts";
import { clipBody as clipTerm } from "../src/terminal.ts";

const URL_ = "http://center.example/mcp";
const TOK = "tok-SECRET-123456";
const mask = (t: string) => scrub(t, URL_, TOK);

for (const [name, clip] of [["mcp", clipMcp], ["terminal", clipTerm]] as const) {
  test(`${name}: a 100KB body is cut to 200 chars + total, secrets stay masked`, () => {
    // the token straddles the cut point: masking must come before cutting
    const body = `${"x".repeat(190)}${TOK}${"y".repeat(100_000)}`;
    const out = clip(body, mask);
    assert.ok(out.length <= 400, `${out.length}`);
    assert.ok(!out.includes("SECRET") && !out.includes("tok-"), out);
    assert.match(out, /…（全 \d+ 文字）$/);
  });
  test(`${name}: JSON and HTML bodies are cut the same way; short ones are kept whole`, () => {
    const json = JSON.stringify({ a: "z".repeat(100_000) });
    const html = `<html>${"<p>row</p>\n".repeat(10_000)}</html>`;
    for (const b of [json, html]) {
      const out = clip(b, mask);
      assert.ok(out.length <= 400, `${out.length}`);
      assert.match(out, /…（全 \d+ 文字）$/);
    }
    assert.equal(clip("short\n body", mask), "short body");
    assert.equal(clip("  ", mask), "(empty body)");
  });
}
