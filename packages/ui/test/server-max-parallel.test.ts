import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMaxParallel } from "../api/server-max-parallel-util";

const RANGE = "1〜32 の整数を入れてください（空にすると既定に戻ります）";

test("empty or blanks is null (back to the server's default)", () => {
  assert.deepEqual(parseMaxParallel(""), { value: null });
  assert.deepEqual(parseMaxParallel("   "), { value: null });
});

test("an integer 1–32 is sent as a number; blanks around it are dropped", () => {
  assert.deepEqual(parseMaxParallel("1"), { value: 1 });
  assert.deepEqual(parseMaxParallel("32"), { value: 32 });
  assert.deepEqual(parseMaxParallel(" 10 "), { value: 10 });
  assert.deepEqual(parseMaxParallel("06"), { value: 6 });
});

test("full-width digits ０-９ are read as digits", () => {
  assert.deepEqual(parseMaxParallel("１０"), { value: 10 });
  assert.deepEqual(parseMaxParallel("\u3000３２\u3000"), { value: 32 });
  assert.deepEqual(parseMaxParallel("\u3000"), { value: null });
  assert.deepEqual(parseMaxParallel("３３"), { error: RANGE });
});

test("out of range stops with the reason", () => {
  for (const raw of ["0", "33", "100", "00"]) assert.deepEqual(parseMaxParallel(raw), { error: RANGE }, raw);
});

test("not an integer stops with the reason (sign, decimal, exponent, letters, also full-width ones)", () => {
  for (const raw of ["-1", "+3", "2.5", "1e1", "abc", "3a", "0x10", "－１", "２．５", "ａｂｃ"]) assert.deepEqual(parseMaxParallel(raw), { error: RANGE }, raw);
});

test("digit look-alikes other than ０-９ are refused (circled, super/subscript, math, roman, full-width signs)", () => {
  for (const raw of ["①", "⑩", "⓪", "²", "¹⁰", "𝟏", "Ⅸ", "－１", "＋３", "２．５", "１０。"]) assert.deepEqual(parseMaxParallel(raw), { error: RANGE }, raw);
  assert.deepEqual(parseMaxParallel("１０"), { value: 10 });
});
