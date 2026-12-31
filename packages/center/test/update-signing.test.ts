// 更新の manifest の署名（docs/ops/update-contract.md 7.1）: 公開物だけの fixture で、署名の検証が通る事・改変を拒む事を確かめる。
// fixture は非本番の検証用鍵で署名したもの。秘密鍵と password は repo に置かない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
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

// 鍵の値は偽物。PATH の先頭の uv は署名を作らない command（署名の工程まで進めば「sign-updater.py が失敗した」で落ちる）
function runSign(manifestText: string, args: string[]): { status: number | null; stderr: string; signatureKept: boolean } {
  const dir = mkdtempSync(join(tmpdir(), "update-signing-"));
  try {
    writeFileSync(join(dir, MANIFEST_NAME), manifestText);
    copyFileSync(SIGNATURE, join(dir, MANIFEST_SIGNATURE_NAME));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "uv"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: "not-a-key", PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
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
  assert.doesNotMatch(r.stderr, /sign-updater/);
  assert.equal(r.signatureKept, true);
});

test("sign-manifest.mjs は dirty が true の manifest に署名しない", () => {
  const m = JSON.parse(readFileSync(MANIFEST, "utf8")) as Record<string, unknown>;
  const r = runSign(JSON.stringify({ ...m, dirty: true }), ["--pubkey", PUBKEY]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /dirty/);
  assert.doesNotMatch(r.stderr, /sign-updater/);
  assert.equal(r.signatureKept, true);
});

test("sign-manifest.mjs は --pubkey が無ければ署名しない", () => {
  const r = runSign(readFileSync(MANIFEST, "utf8"), []);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--pubkey/);
  assert.doesNotMatch(r.stderr, /sign-updater/);
  assert.equal(r.signatureKept, true);
});

test("対照: 契約を満たす manifest と --pubkey なら署名の工程まで進む", () => {
  const r = runSign(readFileSync(MANIFEST, "utf8"), ["--pubkey", PUBKEY]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sign-updater\.py が失敗した/);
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

// --- #278: sign-updater.py（uv）と Tauri CLI の相互互換。鍵は毎回その場で作る合成鍵 ---

const SIGN_UPDATER = fileURLToPath(new URL("../../../scripts/release/sign-updater.py", import.meta.url));
const TAURI = fileURLToPath(new URL("../../desktop/node_modules/.bin/tauri", import.meta.url));
const missing = [
  spawnSync("uv", ["--version"]).status === 0 ? "" : "uv",
  existsSync(TAURI) ? "" : "packages/desktop の tauri CLI",
].filter(Boolean);
const skip = missing.length > 0 ? `${missing.join("・")} が無い` : false;

interface SigningKey {
  path: string;
  pub: string;
  password: string;
}

function withKeys(run: (dir: string, key: SigningKey, other: SigningKey) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "update-signing-"));
  try {
    const make = (name: string, password: string): SigningKey => {
      const path = join(dir, name);
      const r = spawnSync(TAURI, ["signer", "generate", "-w", path, "-p", password], { env: { ...process.env, CI: "true" } });
      assert.equal(r.status, 0);
      return { path, pub: `${path}.pub`, password };
    };
    // 正式な鍵と同じ空の password と、空でない password
    run(dir, make("empty.key", ""), make("other.key", "synthetic-pass"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function signingEnv(key: SigningKey, over: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PATH: key.path, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: key.password };
  delete env.TAURI_SIGNING_PRIVATE_KEY;
  return { ...env, ...over };
}

function signUpdater(artifact: string, pub: string, env: NodeJS.ProcessEnv): { status: number | null; output: string } {
  const r = spawnSync("uv", ["run", "--quiet", "--locked", "--script", SIGN_UPDATER, artifact, "--pubkey", pub], { encoding: "utf8", env });
  return { status: r.status, output: r.stdout + r.stderr };
}

const signatureLines = (path: string): string[] => Buffer.from(readFileSync(path, "utf8"), "base64").toString("utf8").split("\n");
const VALID = { keyid_match: true, file_signature_ok: true, trusted_comment_ok: true };

test("sign-updater.py の署名は Tauri CLI の署名と同じ形で、同じ検証を通る", { skip }, () => {
  withKeys((dir, ...keys) => {
    const artifact = join(dir, "bantou.app.tar.gz");
    writeFileSync(artifact, Buffer.from([0, 1, 2, 255, 10, 13]));
    for (const key of keys) {
      const shapes = [
        () => assert.equal(signUpdater(artifact, key.pub, signingEnv(key)).status, 0),
        () => assert.equal(spawnSync(TAURI, ["signer", "sign", artifact], { env: signingEnv(key) }).status, 0),
      ].map((sign) => {
        rmSync(`${artifact}.sig`, { force: true });
        sign();
        const text = readFileSync(`${artifact}.sig`, "utf8");
        assert.deepEqual(verifyUpdaterSignature(readFileSync(key.pub, "utf8"), readFileSync(artifact), text), VALID);
        const lines = signatureLines(`${artifact}.sig`);
        return { size: text.length, untrusted: lines[0], alg: Buffer.from(lines[1], "base64").toString("latin1", 0, 2), trusted: lines[2].replace(/\d+/, "N"), count: lines.length };
      });
      assert.deepEqual(shapes[0], shapes[1]);
    }
  });
});

test("sign-updater.py は鍵の中身を環境変数で受けても署名する", { skip }, () => {
  withKeys((dir, key) => {
    const artifact = join(dir, MANIFEST_NAME);
    copyFileSync(MANIFEST, artifact);
    const env = signingEnv(key, { TAURI_SIGNING_PRIVATE_KEY: readFileSync(key.path, "utf8") });
    delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
    assert.equal(signUpdater(artifact, key.pub, env).status, 0);
    assert.deepEqual(verifyUpdaterSignature(readFileSync(key.pub, "utf8"), readFileSync(artifact), readFileSync(`${artifact}.sig`, "utf8")), VALID);
  });
});

test("sign-updater.py は失敗したら .sig を残さず、鍵と password を出力しない", { skip }, () => {
  withKeys((dir, key, other) => {
    const artifact = join(dir, MANIFEST_NAME);
    copyFileSync(MANIFEST, artifact);
    const broken = join(dir, "broken.key");
    writeFileSync(broken, readFileSync(key.path, "utf8").slice(0, 200));
    const secrets = [key, other].map((k) => readFileSync(k.path, "utf8"));
    const cases: [string, string, NodeJS.ProcessEnv, RegExp][] = [
      ["別の公開鍵", other.pub, signingEnv(key), /検証できなかった/],
      ["違う password", other.pub, signingEnv(other, { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "wrong-pass" }), /秘密鍵を開けない/],
      ["壊れた鍵", key.pub, signingEnv(key, { TAURI_SIGNING_PRIVATE_KEY_PATH: broken }), /秘密鍵の形が不正/],
      ["鍵が 2 つ", key.pub, signingEnv(key, { TAURI_SIGNING_PRIVATE_KEY: secrets[1] }), /両方が在る/],
      ["公開鍵が無い", join(dir, "none.pub"), signingEnv(key), /公開鍵を読めない/],
      ["壊れた公開鍵", broken, signingEnv(key), /公開鍵の形が不正/],
      ["鍵が無い", key.pub, signingEnv(key, { TAURI_SIGNING_PRIVATE_KEY_PATH: "" }), /鍵は作らない/],
    ];
    for (const [name, pub, env, message] of cases) {
      writeFileSync(`${artifact}.sig`, "stale");
      const r = signUpdater(artifact, pub, env);
      assert.equal(r.status, 1, name);
      assert.match(r.output, message, name);
      assert.equal(existsSync(`${artifact}.sig`), false, name);
      for (const s of [...secrets, "synthetic-pass", "wrong-pass"]) assert.equal(r.output.includes(s), false, name);
    }
  });
});

test("sign-manifest.mjs は sign-updater.py で署名し、Center の検証を通る", { skip }, () => {
  withKeys((dir, key, other) => {
    copyFileSync(MANIFEST, join(dir, MANIFEST_NAME));
    const signature = join(dir, MANIFEST_SIGNATURE_NAME);
    const run = (pub: string): number | null => spawnSync("node", [SIGN, dir, "--pubkey", pub], { env: signingEnv(key) }).status;
    assert.equal(run(key.pub), 0);
    assert.deepEqual(verifyUpdaterSignature(readFileSync(key.pub, "utf8"), readFileSync(MANIFEST), readFileSync(signature, "utf8")), VALID);
    assert.equal(run(other.pub), 1);
    assert.equal(existsSync(signature), false);
  });
});
