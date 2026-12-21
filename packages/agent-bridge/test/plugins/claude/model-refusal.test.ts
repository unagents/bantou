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
  const out = modelRefusalText(`model ${M} does not exist\nsk-ant-FAKEFAKE12345678 and ${M}2`, M)!;
  assert.equal(out, sentence(M, "見つからない"));
});

test("種類: 提供元の 404 / 400 / 403 の JSON・selected model の文・地域・権限・not supported", () => {
  const cases: [string, string, string][] = [
    ["404 JSON", `API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: ${M}"}}`, "見つからない"],
    ["issue with the selected model（not exist）", `There's an issue with the selected model (${M}). It may not exist or you may not have access to it.`, "見つからない"],
    ["400 JSON（model の断り）", `{"type":"error","error":{"type":"invalid_request_error","message":"model: ${M}"}}`, "分からない"],
    ["selected model だけ", `There's an issue with the selected model (${M}).`, "分からない"],
    ["403 JSON", `API Error: 403 {"type":"error","error":{"type":"permission_error","message":"model: ${M}"}}`, "権限が無い"],
    ["地域", `model ${M} is not available in your region`, "この地域では使えない"],
    ["country", `model ${M} is not available in your country`, "この地域では使えない"],
    ["codex not supported", `The '${M}' model is not supported when using Codex with a ChatGPT account.`, "この使い方では使えない"],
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

test("D125: 起動の値が文に在るだけでは文脈にしない", () => {
  assert.equal(modelRefusalText(`403 permission_error for ${M}`, M), undefined);
  assert.equal(modelRefusalText("403 permission_error for opus", "opus"), undefined);
  assert.equal(modelRefusalText(`${M} not found`, M), undefined);
});

test("種類: 別名（opus）で起動して完全な名前が出る時も、出すのは起動の値", () => {
  const out = modelRefusalText(`API Error: 404 {"error":{"type":"not_found_error","message":"model: claude-opus-4-1-20250805"}}`, "opus")!;
  assert.equal(out, sentence("opus", "見つからない"));
  assert.ok(!out.includes("20250805"));
});

test("モデルの値: 制御文字を除いて 60 字まで / 値が無ければ何も出さない", () => {
  const v = `a\u0007b${"x".repeat(100)}`;
  const out = modelRefusalText(`There's an issue with the selected model. It may not exist.`, v)!;
  assert.equal(out, sentence(`ab${"x".repeat(58)}`, "見つからない"));
  assert.equal(modelRefusalText("model x does not exist", null), undefined);
  assert.equal(modelRefusalText("model x does not exist", ""), undefined);
});

test("目印の無い失敗は何も足さない（undefined）", () => {
  for (const t of ["something else entirely", "", undefined, "\u0000\u0001abc", `segfault at ${M}`, "ECONNRESET", "overloaded_error"]) assert.equal(modelRefusalText(t as string | undefined, M), undefined, String(t));
});

test("大きい入力は速い", () => {
  let t = Date.now();
  modelRefusalText(`invalid model\n${"x".repeat(10 * 1024 * 1024)}`, M);
  modelRefusalText("a".repeat(100000), M);
  assert.ok(Date.now() - t < 200);
});

test("D120: 見直しの入力の形は、決まった文を出さない", () => {
  const none: [string, string][] = [
    ["loading models\nEACCES: permission denied, open '/tmp/x'", M],
    ["ENOENT: not found /home/u/.cache/models/x", M],
    ["model: cannot list regions", M],
    ["error: unknown option '--thinking' not supported by model", M],
    ["503 The model is temporarily unavailable", M],
    [`529 overloaded_error model ${M}`, M],
    [`429 rate limit for ${M}`, M],
    ["ENOENT not found: /usr/bin/node", "o"],
    ["エラー: opus で失敗", "opus"],
    ["model foo not found\nSegmentation fault", "opus"],
    ["regions: 404 opus2", "opus"],
  ];
  for (const [t, m] of none) {
    const out = modelRefusalText(t, m);
    // 「model foo not found」は値 foo が無い起動なので、前の起動の分は interactive 側で捨てる。ここでは値 opus の語が無い行は出ない
    assert.equal(out, undefined, t);
  }
});

test("D120: 同じ行の中で文脈と種類が合う時だけ（別の行の目印は拾わない）", () => {
  assert.equal(modelRefusalText(`model ${M} ok\nEACCES: permission denied`, M), undefined);
  assert.equal(modelRefusalText(`does not exist\nusing model ${M}`, M), undefined);
  assert.equal(modelRefusalText(`model ${M} does not exist`, M), sentence(M, "見つからない"));
});

test("D120: 値の整形", () => {
  const f = (v: string) => modelRefusalText(`There's an issue with the selected model`, v);
  assert.equal(f("\u001b[31mopus\u001b[0m"), sentence("opus", "分からない"));
  assert.equal(f("op\u200bus"), sentence("opus", "分からない"));
  assert.equal(f("a\u202eb"), sentence("ab", "分からない"));
  assert.equal(f("「x」。session"), sentence("x。session", "分からない"));
  assert.equal(f("a".repeat(59) + "😀"), sentence("a".repeat(59) + "😀", "分からない"));
  assert.equal(f("a".repeat(59) + "😀😀"), sentence("a".repeat(59) + "😀", "分からない"));
  assert.equal(f("a".repeat(59) + " y"), sentence("a".repeat(59), "分からない"));
});

test("D120: 正しい形は今の種類のまま", () => {
  assert.equal(modelRefusalText(`API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: ${M}"}}`, M), sentence(M, "見つからない"));
  assert.equal(modelRefusalText(`403 {"error":{"type":"permission_error","message":"model: ${M}"}}`, M), sentence(M, "権限が無い"));
  assert.equal(modelRefusalText(`model ${M} is not available in your region`, M), sentence(M, "この地域では使えない"));
  assert.equal(modelRefusalText(`The '${M}' model is not supported when using Codex with a ChatGPT account`, M), sentence(M, "この使い方では使えない"));
  assert.equal(modelRefusalText(`invalid model ${M}`, M), undefined);
});

// D122: result 行の文は normalize が種類の token にする。提供元の文は reason・event に載らない
import { createNormalizer } from "../../../src/plugins/claude/normalize.js";
import { modelRefusalTextFromToken, resultReasonToken } from "../../../src/plugins/claude/errors.js";

const resultReason = (text: string, model?: string): { reason: string | undefined; json: string } => {
  const n = createNormalizer({ sessionId: "s", modelValue: model });
  const out = n.pushText(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: text, session_id: "s" }));
  const te = out.find((o) => o.type === "event" && o.event.kind === "turn_end") as { event: { reason?: string } } | undefined;
  return { reason: te?.event.reason, json: JSON.stringify(out) };
};

test("D122: result 行の文 → 種類の token", () => {
  const cases: [string, string][] = [
    [`There's an issue with the selected model (${M}). It may not exist or you may not have access to it.`, "model_refused:not_found"],
    [`API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: ${M}"}}`, "model_refused:not_found"],
    [`API Error: 403 {"type":"error","error":{"type":"permission_error","message":"model: ${M}"}}`, "model_refused:permission"],
    [`The model ${M} is not available in your region`, "model_refused:region"],
    [`There's an issue with the selected model (${M}).`, "model_refused:unknown"],
    ["Not logged in · Please run /login", "auth"],
    ["API Error: 401 authentication_failed", "auth"],
    ["API Error: 529 Overloaded", "is_error"],
    [`API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"model ${M} Overloaded"}}`, "is_error"],
    ["rate limit reached for model", "is_error"],
    ["something else", "is_error"],
  ];
  for (const [text, token] of cases) {
    assert.equal(resultReasonToken(text, M), token);
    assert.equal(resultReason(text, M).reason, token, text);
  }
});

test("D122: token → 決まった文（モデルの値が在る時だけ。auth・is_error は出さない）", () => {
  assert.equal(modelRefusalTextFromToken("model_refused:not_found", M), sentence(M, "見つからない"));
  assert.equal(modelRefusalTextFromToken("model_refused:permission", M), sentence(M, "権限が無い"));
  assert.equal(modelRefusalTextFromToken("model_refused:region", M), sentence(M, "この地域では使えない"));
  assert.equal(modelRefusalTextFromToken("model_refused:usage", M), sentence(M, "この使い方では使えない"));
  assert.equal(modelRefusalTextFromToken("model_refused:unknown", M), sentence(M, "分からない"));
  for (const t of ["auth", "is_error", "x", undefined]) assert.equal(modelRefusalTextFromToken(t, M), undefined);
  assert.equal(modelRefusalTextFromToken("model_refused:not_found", null), undefined);
});

test("D122 漏れ: result 行の道でも、提供元の文の語は reason・event に出ない（形 × 秘密 × 前置）", () => {
  let n = 0;
  for (const shape of SHAPES) for (const s of SECRETS) for (const pre of PREFIX) {
    const input = pre + shape(s);
    const { reason, json } = resultReason(input);
    n++;
    assert.match(String(reason), /^(auth|is_error|model_refused:(not_found|permission|region|usage|unknown))$/, input);
    for (const w of words(input).filter((w) => w.length >= 5 && !/^(error|model|region|country|permission|forbidden|supported|selected|issue|type|token|authorization|bearer|message|api_key|password|authentication_failed)$/i.test(w) && !["event", "turn_end"].includes(w))) {
      assert.ok(!json.includes(w), `${JSON.stringify(input)} -> 漏れた語: ${w}`);
    }
  }
  assert.ok(n >= 144, String(n));
});

// D125: 断りと見なすのは、提供元の既知のモデルの断りの形だけ（語の近さ・起動の値が在るだけは文脈にしない）
test("D125: 誤判定の形は、決まった文を出さない（stderr の道・result の道）", () => {
  const bad = [
    "model: tool Read failed: permission denied /etc/shadow, model not available for this tool",
    "The model's context window is not available; permission denied to write file",
    "Error: invalid model name in your config; file not found",
  ];
  for (const t of bad) {
    assert.equal(modelRefusalText(t, M), undefined, t);
    assert.equal(resultReasonToken(t), "is_error", t);
  }
  const enoent = "ENOENT: file not found /tmp/claude-sonnet-4-5.json";
  assert.equal(modelRefusalText(enoent, "claude-sonnet-4-5"), undefined);
  assert.equal(resultReasonToken(enoent), "is_error");
});

test("D125: 既知の形 → 種類", () => {
  const cases: [string, string][] = [
    [`There's an issue with the selected model (${M}). It may not exist.`, "見つからない"],
    [`There's an issue with the selected model (${M}). It may not have access to it.`, "権限が無い"],
    [`There's an issue with the selected model (${M}).`, "分からない"],
    [`{"type":"error","error":{"type":"not_found_error","message":"model: ${M}"}}`, "見つからない"],
    [`{"type":"error","error":{"message":"model: ${M}","type":"not_found_error"}}`, "見つからない"],
    [`{"type":"error","error":{"type":"permission_error","message":"model: ${M}"}}`, "権限が無い"],
    [`{"type":"error","error":{"type":"invalid_request_error","message":"model: ${M}"}}`, "分からない"],
    [`The '${M}' model is not supported when using Codex with a ChatGPT account.`, "この使い方では使えない"],
    [`model ${M} does not exist`, "見つからない"],
    [`The model '${M}' does not exist`, "見つからない"],
    [`model ${M} is not available in your region`, "この地域では使えない"],
    [`model ${M} is not available in your country`, "この地域では使えない"],
  ];
  for (const [t, kind] of cases) assert.equal(modelRefusalText(t, M), sentence(M, kind), t);
  // 一時的な障害の行は除く
  assert.equal(modelRefusalText(`529 {"type":"error","error":{"type":"invalid_request_error","message":"model: ${M} overloaded"}}`, M), undefined);
  // JSON でも、モデルを名指さない message は断りにしない
  assert.equal(modelRefusalText(`{"error":{"type":"permission_error","message":"tool Read denied"}}`, M), undefined);
});

// D128: 断りと見なす形を絞る（主語が model の語なら何でも通る・message の先頭が model なだけで通る、を外す）
const V = "claude-opus-4-1";
const jerr = (type: string, message: string) => `{"type":"error","error":{"type":"${type}","message":"${message}"}}`;

test("D128: 断りでない形は、決まった文を出さない（stderr の道・result の道）", () => {
  const bad = [
    "database model User does not exist",
    "ORM model Foo does not exist",
    "tool: the model 'x' does not exist yet, creating",
    `model "Foo" is not available in your region`,
    jerr("permission_error", "model files permission denied"),
    jerr("not_found_error", "model directory not found"),
    jerr("invalid_request_error", "model max tokens exceeded"),
    jerr("invalid_request_error", "model-context-protocol server X failed"),
    jerr("invalid_request_error", "model: Input should be a valid string"),
  ];
  for (const t of bad) {
    assert.equal(modelRefusalText(t, V), undefined, t);
    assert.equal(resultReasonToken(t, V), "is_error", t);
  }
});

test("D128: 正しい形は種類のまま（stderr の道・result の道）", () => {
  const ok: [string, string, string][] = [
    [`There's an issue with the selected model (x). It may not exist or you may not have access to it.`, "見つからない", "model_refused:not_found"],
    [`There's an issue with the selected model (x). It may not have access to it.`, "権限が無い", "model_refused:permission"],
    [`There's an issue with the selected model (x).`, "分からない", "model_refused:unknown"],
    [jerr("not_found_error", "model: claude-x"), "見つからない", "model_refused:not_found"],
    [`403 ${jerr("permission_error", `model: ${V}`)}`, "権限が無い", "model_refused:permission"],
    [`  ${jerr("invalid_request_error", ` model: claude-x `)}`, "分からない", "model_refused:unknown"],
    [`The '${V}' model is not supported when using Codex with a ChatGPT account.`, "この使い方では使えない", "model_refused:usage"],
    [`model ${V} does not exist`, "見つからない", "model_refused:not_found"],
    [`The model '${V}' does not exist`, "見つからない", "model_refused:not_found"],
    [`model "${V}" is not available in your region`, "この地域では使えない", "model_refused:region"],
    [`model ${V} is not available in your country`, "この地域では使えない", "model_refused:region"],
  ];
  for (const [t, kind, token] of ok) {
    assert.equal(modelRefusalText(t, V), sentence(V, kind), t);
    assert.equal(resultReasonToken(t, V), token, t);
  }
  // 起動の値と違う <X> は断りにしない
  assert.equal(modelRefusalText("model claude-other does not exist", V), undefined);
  assert.equal(resultReasonToken("model claude-other does not exist", V), "is_error");
  // 起動の値が分からない result の道では、4 の形は断りにしない
  assert.equal(resultReasonToken(`model ${V} does not exist`), "is_error");
  // 別の行の断りは断りとする（503 の行は除く）
  assert.equal(modelRefusalText(`model ${V} does not exist\n503 service unavailable`, V), sentence(V, "見つからない"));
});
