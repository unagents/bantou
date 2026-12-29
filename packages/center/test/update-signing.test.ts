// 更新の manifest の署名（docs/ops/update-contract.md 7.1）: 公開物だけの fixture で、署名の検証が通る事・改変を拒む事を確かめる。
// fixture は非本番の検証用鍵で署名したもの。秘密鍵と password は repo に置かない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MANIFEST_NAME, MANIFEST_SIGNATURE_NAME, parseUpdateManifest } from "../src/update-manifest.js";
import { verifyUpdaterSignature } from "../src/update-signature.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/update-signing/", import.meta.url));
const VERIFY = fileURLToPath(new URL("../scripts/verify-updater.mjs", import.meta.url));
const SIGN = fileURLToPath(new URL("../scripts/sign-manifest.mjs", import.meta.url));
const PUBKEY = join(FIXTURES, "updater-fixture.key.pub");
const MANIFEST = join(FIXTURES, MANIFEST_NAME);
const SIGNATURE = join(FIXTURES, MANIFEST_SIGNATURE_NAME);

function verify(manifest: string): { status: number | null; result: Record<string, unknown> } {
  const r = spawnSync("node", [VERIFY, PUBKEY, manifest, SIGNATURE], { encoding: "utf8" });
  return { status: r.status, result: JSON.parse(r.stdout) as Record<string, unknown> };
}

test("fixture の manifest は契約の形を満たす", () => {
  const m = parseUpdateManifest(readFileSync(MANIFEST, "utf8"));
  assert.equal(m.files.length, 2);
});

test("署名した manifest は公開鍵だけで検証が通る", () => {
  const { status, result } = verify(MANIFEST);
  assert.equal(status, 0);
  assert.equal(result.keyid_match, true);
  assert.equal(result.file_signature_ok, true);
  assert.equal(result.trusted_comment_ok, true);
});

test("1 byte でも変えた manifest は検証が落ちる", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-signing-"));
  try {
    const tampered = join(dir, MANIFEST_NAME);
    writeFileSync(tampered, Buffer.concat([readFileSync(MANIFEST), Buffer.from("X")]));
    const { status, result } = verify(tampered);
    assert.equal(status, 1);
    assert.equal(result.file_signature_ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sign-manifest.mjs の file 名は共通契約の定数と同じ", async () => {
  const sign = (await import("../scripts/sign-manifest.mjs")) as { MANIFEST_NAME: string; MANIFEST_SIGNATURE_NAME: string };
  assert.equal(sign.MANIFEST_NAME, MANIFEST_NAME);
  assert.equal(sign.MANIFEST_SIGNATURE_NAME, MANIFEST_SIGNATURE_NAME);
});

test("sign-manifest.mjs は鍵の指定が無ければ落ち、既存の署名に触れない", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-signing-"));
  try {
    copyFileSync(MANIFEST, join(dir, MANIFEST_NAME));
    copyFileSync(SIGNATURE, join(dir, MANIFEST_SIGNATURE_NAME));
    const env = { ...process.env };
    delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
    delete env.TAURI_SIGNING_PRIVATE_KEY;
    const r = spawnSync("node", [SIGN, dir], { encoding: "utf8", env });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /TAURI_SIGNING_PRIVATE_KEY/);
    assert.ok(existsSync(join(dir, MANIFEST_SIGNATURE_NAME)));
    assert.deepEqual(readFileSync(join(dir, MANIFEST_SIGNATURE_NAME)), readFileSync(SIGNATURE));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("共有の検証関数は fixture の署名を通す", () => {
  const r = verifyUpdaterSignature(readFileSync(PUBKEY, "utf8"), readFileSync(MANIFEST), readFileSync(SIGNATURE, "utf8"));
  assert.deepEqual(r, { keyid_match: true, file_signature_ok: true, trusted_comment_ok: true });
});

test("共有の検証関数は改変した bytes を拒む", () => {
  const data = Buffer.concat([readFileSync(MANIFEST), Buffer.from(" ")]);
  const r = verifyUpdaterSignature(readFileSync(PUBKEY, "utf8"), data, readFileSync(SIGNATURE, "utf8"));
  assert.equal(r.keyid_match, true);
  assert.equal(r.file_signature_ok, false);
});

test("共有の検証関数は形の崩れた入力で Error を投げる", () => {
  assert.throws(() => verifyUpdaterSignature("", readFileSync(MANIFEST), readFileSync(SIGNATURE, "utf8")), Error);
  assert.throws(() => verifyUpdaterSignature(readFileSync(PUBKEY, "utf8"), readFileSync(MANIFEST), "AAAA"), Error);
});

// --- PR 217 review: 署名前の契約検査、--pubkey 必須、未対応の algorithm の拒否 ---

// 鍵の値は偽物。TAURI_BIN は署名を作らない command（署名の工程まで進めば「tauri signer sign が失敗した」で落ちる）
function runSign(manifestText: string, args: string[]): { status: number | null; stderr: string; signatureKept: boolean } {
  const dir = mkdtempSync(join(tmpdir(), "update-signing-"));
  try {
    writeFileSync(join(dir, MANIFEST_NAME), manifestText);
    copyFileSync(SIGNATURE, join(dir, MANIFEST_SIGNATURE_NAME));
    const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: "not-a-key", TAURI_BIN: "false" };
    const r = spawnSync("node", [SIGN, dir, ...args], { encoding: "utf8", env });
    const kept = existsSync(join(dir, MANIFEST_SIGNATURE_NAME)) && readFileSync(join(dir, MANIFEST_SIGNATURE_NAME)).equals(readFileSync(SIGNATURE));
    return { status: r.status, stderr: r.stderr, signatureKept: kept };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("sign-manifest.mjs は契約を満たさない manifest に署名しない", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8")) as Record<string, unknown>;
  const r = runSign(JSON.stringify({ ...m, version: "0.1" }), ["--pubkey", PUBKEY]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /契約を満たさない/);
  assert.doesNotMatch(r.stderr, /tauri signer sign/);
  assert.equal(r.signatureKept, true);
});

test("sign-manifest.mjs は dirty が true の manifest に署名しない", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8")) as Record<string, unknown>;
  const r = runSign(JSON.stringify({ ...m, dirty: true }), ["--pubkey", PUBKEY]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /dirty/);
  assert.doesNotMatch(r.stderr, /tauri signer sign/);
  assert.equal(r.signatureKept, true);
});

test("sign-manifest.mjs は --pubkey が無ければ署名しない", () => {
  const r = runSign(readFileSync(MANIFEST, "utf8"), []);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--pubkey/);
  assert.doesNotMatch(r.stderr, /tauri signer sign/);
  assert.equal(r.signatureKept, true);
});

test("対照: 契約を満たす manifest と --pubkey なら署名の工程まで進む", () => {
  const r = runSign(readFileSync(MANIFEST, "utf8"), ["--pubkey", PUBKEY]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /tauri signer sign が失敗した/);
  assert.equal(r.signatureKept, false);
});

// 公開鍵・署名の 2 行目（base64）の先頭 2 byte が algorithm
function withAlgorithm(text: string, alg: string): string {
  const lines = Buffer.from(text.trim(), "base64").toString("utf8").split("\n");
  const raw = Buffer.from(lines[1], "base64");
  raw.write(alg, 0, 2, "latin1");
  lines[1] = raw.toString("base64");
  return Buffer.from(lines.join("\n")).toString("base64");
}

test("共有の検証関数は未対応の署名 algorithm を拒む", () => {
  const sig = withAlgorithm(readFileSync(SIGNATURE, "utf8"), "XX");
  assert.throws(() => verifyUpdaterSignature(readFileSync(PUBKEY, "utf8"), readFileSync(MANIFEST), sig), /署名の algorithm が未対応/);
});

test("共有の検証関数は未対応の公開鍵 algorithm を拒む", () => {
  const pub = withAlgorithm(readFileSync(PUBKEY, "utf8"), "XX");
  assert.throws(() => verifyUpdaterSignature(pub, readFileSync(MANIFEST), readFileSync(SIGNATURE, "utf8")), /公開鍵の algorithm が未対応/);
});

test("対照: algorithm を legacy の Ed に書き換えた署名は Error にならず、検証が落ちる", () => {
  const sig = withAlgorithm(readFileSync(SIGNATURE, "utf8"), "Ed");
  const r = verifyUpdaterSignature(readFileSync(PUBKEY, "utf8"), readFileSync(MANIFEST), sig);
  assert.equal(r.keyid_match, true);
  assert.equal(r.file_signature_ok, false);
});
