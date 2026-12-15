// scrub must finish in linear time on hostile text (no `scheme://` + userinfo).
import assert from "node:assert/strict";
import { test } from "node:test";
import { scrub } from "../src/mcp.ts";

const URL0 = "http://127.0.0.1:1/";
function ms(text: string): number {
  const t = performance.now();
  scrub(text, URL0, "tok");
  return performance.now() - t;
}

test("scrub: long lowercase run, `a://` repeats, long URL without @ are fast", () => {
  assert.ok(ms("a".repeat(100_000)) < 50);
  assert.ok(ms("a://".repeat(25_000)) < 50);
  assert.ok(ms("http://" + "b".repeat(100_000)) < 50);
  assert.ok(ms("a1.+-".repeat(20_000)) < 50);
});

test("scrub: userinfo still removed (user:pass, upper case, long scheme, consecutive URLs)", () => {
  assert.equal(scrub("see http://u:p@host/x", URL0, undefined), "see http://host/x");
  assert.equal(scrub("HTTPS://u:p@h/", URL0, undefined), "HTTPS://h/");
  assert.equal(scrub("git+ssh.x-y://tok@h", URL0, undefined), "git+ssh.x-y://h");
  const long = "a".repeat(5000);
  assert.equal(scrub(`${long}://u:p@h`, URL0, undefined), `${long}://h`);
  assert.equal(scrub("a://u@h b://v:w@i", URL0, undefined), "a://h b://i");
  assert.equal(scrub("1://u@h", URL0, undefined), "1://u@h");
});
