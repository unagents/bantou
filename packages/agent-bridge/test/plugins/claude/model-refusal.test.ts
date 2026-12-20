// D118: 断りの理由は、提供元の文を 1 文字も出さず、決まった日本語の文と理由の種類だけにする。
import assert from "node:assert/strict";
import { test } from "node:test";
import { modelRefusalText } from "../../../src/plugins/claude/errors.js";

const M = "claude-sonnet-4-5-20250929";
const sentence = (m: string, kind: string) => `claude がモデル「${m}」を使えないと答えた（${kind}）。session の設定でモデルを選び直す`;
const words = (s: string) => s.split(/[^A-Za-z0-9_]+/).filter((w) => w !== "");

const SECRETS = ["sk-ant-FAKEFAKE12345678", "hunter2pass", "abcdefghijkl", "FAKEKEYVALUE99", "pass:word", "xyzzy", "qwerty", "ghp_FAKE1234567890", "AKIAFAKEFAKEFAKEFAKE", "eyJhbGciOi.payload.sig"];
// 見直しの入力の形（鍵・秘密・環境変数・JSON・引用符・句読点・user:pass@host・Authorization・英字だけの短い秘密・model: <秘密>）× 断りの目印の有無
const SHAPES = [
  (s: string) => `{"api_key":"${s}"}`,
  (s: string) => `{"password": "${s}"}`,
  (s: string) => `{"type":"error","error":{"type":"not_found_error","message":"model: ${s}"}}`,
  (s: string) => `api_key\n${s}`,
  (s: string) => `key ${s}`,
  (s: string) => `the token is ${s}`,
  (s: string) => `postgres://user:${s}@host/db`,
  (s: string) => `user:${s}@host`,
  (s: string) => `HOME=/home/x\nAPI_KEY=${s}\nPATH=/usr/bin`,
  (s: string) => `Authorization: Bearer ${s}`,
  (s: string) => `name="two words ${s}"`,
  (s: string) => `model: ${s}`,
  (s: string) => `There's an issue with the selected model (${s}). It may not exist or you may not have access to it.`,
  (s: string) => `Error: model '${s}', does not exist; permission "${s}".`,
  (s: string) => `{"error":{"type":"permission_error","message":"${s} forbidden 403"}}`,
  (s: string) => `region ${s} not supported, country=${s}`,
];
const PREFIX = ["", "noise\n", "\u001b[31m"];

test("漏れ: 入力の語のうち、決まった文とモデルの値に無い語は、出た文に 1 つも出ない（機械的に確かめる）", () => {
  let n = 0;
  let produced = 0;
  for (const shape of SHAPES) for (const s of SECRETS) for (const pre of PREFIX) {
    for (const model of [M, "opus"]) {
      const input = pre + shape(s);
      const out = modelRefusalText(input, model);
      n++;
      if (out === undefined) continue;
      produced++;
      const allowed = new Set([...words(M), ...words(model), ...words(sentence(model, "見つからない"))]);
      const residual = new Set(words(input).filter((w) => !allowed.has(w)));
      const outWords = new Set(words(out));
      for (const w of residual) assert.ok(!outWords.has(w) && (w.length < 3 || !out.includes(w)), `${JSON.stringify(input)} -> ${out} 漏れた語: ${w}`);
      assert.match(out, /^claude がモデル「[^」]+」を使えないと答えた（[^）]+）。session の設定でモデルを選び直す$/);
    }
  }
  assert.ok(n >= 114, String(n));
  assert.ok(produced > 0);
});

test("漏れ: 入力に決まった文の語・モデルの値が混ざっても、出るのは決まった文だけ", () => {
  const out = modelRefusalText(`model ${M} not found\nsk-ant-FAKEFAKE12345678 and ${M}2`, M)!;
  assert.equal(out, sentence(M, "見つからない"));
});

test("種類: 提供元の 404 / 400 / 403 の JSON・selected model の文・地域・権限・not supported", () => {
  const cases: [string, string, string][] = [
    ["404 JSON", `API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: ${M}"}}`, "見つからない"],
    ["issue with the selected model（not exist）", `There's an issue with the selected model (${M}). It may not exist or you may not have access to it.`, "見つからない"],
    ["400 JSON（目印なし・model の断り）", `{"type":"error","error":{"type":"invalid_request_error","message":"invalid model ${M}"}}`, "分からない"],
    ["selected model だけ", `There's an issue with the selected model (${M}).`, "分からない"],
    ["403 JSON", `API Error: 403 {"type":"error","error":{"type":"permission_error","message":"model access denied"}}`, "権限が無い"],
    ["forbidden", `Forbidden: model ${M}`, "権限が無い"],
    ["地域", `model ${M} is not available in your region`, "この地域では使えない"],
    ["country", `Model is not available in your country`, "この地域では使えない"],
    ["codex not supported", `The '${M}' model is not supported when using Codex with a ChatGPT account.`, "この使い方では使えない"],
    ["英語以外（値あり）", `モデル ${M} は使えません`, "分からない"],
  ];
  for (const [label, text, kind] of cases) assert.equal(modelRefusalText(text, M), sentence(M, kind), label);
});

test("D119: モデルと関係ない文は、種類の目印があっても決まった文を出さない", () => {
  const unrelated = [
    "EACCES: permission denied, open '/home/x/.claude/cache.json'",
    "proxy error: HTTP 403 Forbidden from proxy.corp.example:8080",
    "network error: connect ETIMEDOUT to eu-region-1.example.com (region lookup failed)",
    "GET https://example.com/missing returned 404 Not Found",
    "country code lookup failed; feature not supported",
  ];
  for (const t of unrelated) assert.equal(modelRefusalText(t, M), undefined, t);
});

test("D119: 起動の値が文に在れば文脈あり（model の語が無くても）", () => {
  assert.equal(modelRefusalText(`403 permission_error for ${M}`, M), sentence(M, "権限が無い"));
  assert.equal(modelRefusalText("403 permission_error for opus", "opus"), sentence("opus", "権限が無い"));
  assert.equal(modelRefusalText("403 permission_error for something", "opus"), undefined);
});

test("種類: 別名（opus）で起動して完全な名前が出る時も、出すのは起動の値", () => {
  const out = modelRefusalText(`API Error: 404 {"error":{"type":"not_found_error","message":"model: claude-opus-4-1-20250805"}}`, "opus")!;
  assert.equal(out, sentence("opus", "見つからない"));
  assert.ok(!out.includes("20250805"));
});

test("モデルの値: 制御文字を除いて 60 字まで / 値が無ければ何も出さない", () => {
  const out = modelRefusalText("model not found", `a\u0007b\n${"x".repeat(100)}`)!;
  assert.equal(out, sentence(`ab${"x".repeat(58)}`, "見つからない"));
  assert.equal(modelRefusalText("model not found", null), undefined);
  assert.equal(modelRefusalText("model not found", ""), undefined);
});

test("目印の無い失敗は何も足さない（undefined）", () => {
  for (const t of ["something else entirely", "", undefined, "\u0000\u0001abc", `segfault at ${M}`, "ECONNRESET", "overloaded_error"]) assert.equal(modelRefusalText(t as string | undefined, M), undefined, String(t));
});

test("大きい入力は速い", () => {
  let t = Date.now();
  modelRefusalText(`model not found\n${"x".repeat(10 * 1024 * 1024)}`, M);
  modelRefusalText("a".repeat(100000), M);
  assert.ok(Date.now() - t < 200);
});
