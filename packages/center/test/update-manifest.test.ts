// 更新の manifest の共通契約（docs/ops/update-contract.md 7.2・7.6）: 契約の形だけを通し、それ以外を拒む事を確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkArtifact,
  MANIFEST_NAME,
  MANIFEST_SIGNATURE_NAME,
  parseUpdateManifest,
  selectUpdateFile,
  UpdateManifestError,
} from "../src/update-manifest.js";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

type Loose = Record<string, unknown>;
function good(): { version: string; commit: string; files: Loose[] } {
  return {
    version: "0.1.81",
    commit: COMMIT,
    files: [
      { os: "linux", arch: "x64", filename: "bantou-center-0.1.81-linux-x64", sha256: SHA_A, size: 1000 },
      { os: "linux", arch: "arm64", filename: "bantou-center-0.1.81-linux-arm64", sha256: SHA_B, size: 2000 },
    ],
  };
}
function rejects(value: unknown, pattern: RegExp): void {
  assert.throws(
    () => parseUpdateManifest(typeof value === "string" ? value : JSON.stringify(value)),
    (e: unknown) => e instanceof UpdateManifestError && pattern.test(e.message),
  );
}
/** 1 番目の file の 1 項目だけを差し替えた manifest。 */
function withFile(key: string, value: unknown): unknown {
  const m = good();
  const first = { ...(m.files[0] as Loose) };
  if (value === undefined) delete first[key];
  else first[key] = value;
  m.files[0] = first;
  return m;
}

test("file 名は契約のまま", () => {
  assert.equal(MANIFEST_NAME, "manifest.json");
  assert.equal(MANIFEST_SIGNATURE_NAME, "manifest.json.sig");
});

test("契約の形の manifest を、文字列からも bytes からも読める", () => {
  const source = JSON.stringify(good());
  assert.deepEqual(parseUpdateManifest(source), good());
  assert.deepEqual(parseUpdateManifest(new TextEncoder().encode(source)), good());
});

test("契約に無い項目は捨てる", () => {
  const m = good() as Loose & { files: Loose[] };
  m.builtAt = "2026-12-28T00:00:00Z";
  (m.files[0] as Loose).bunTarget = "bun-linux-x64";
  assert.deepEqual(parseUpdateManifest(JSON.stringify(m)), good());
});

test("JSON でない・UTF-8 でない・object でない物を拒む", () => {
  rejects("{", /JSON でない/);
  rejects("[]", /object でない/);
  rejects("null", /object でない/);
  assert.throws(() => parseUpdateManifest(new Uint8Array([0xff, 0xfe])), /UTF-8 でない/);
});

test("version と commit の形を確かめる", () => {
  for (const version of [undefined, 1, "", "v0.1.81", "0.1", "0.1.81.2", "0.1.81-", "0.1.81+build", "0.1.81-rc_1", "latest"]) rejects({ ...good(), version }, /version/);
  // 接尾辞付きの版は、center に埋め込む版（version.ts の APP_VERSION）と同じ形として通す。
  for (const version of ["0.1.81-rc1", "0.1.127-jaisdk0102.4"]) assert.equal(parseUpdateManifest(JSON.stringify({ ...good(), version })).version, version);
  for (const commit of [undefined, "", "abc1234", COMMIT.toUpperCase(), `${COMMIT}0`, "g".repeat(40)]) rejects({ ...good(), commit }, /commit/);
});

test("files は空でない配列", () => {
  rejects({ ...good(), files: undefined }, /files/);
  rejects({ ...good(), files: [] }, /files/);
  rejects({ ...good(), files: {} }, /files/);
  rejects({ ...good(), files: [null] }, /files\[0\]/);
});

test("file の各項目の形を確かめる", () => {
  for (const os of [undefined, "", "Linux", "linux/x", 1]) rejects(withFile("os", os), /files\[0\]\.os/);
  for (const arch of [undefined, "", "X64", "x64 "]) rejects(withFile("arch", arch), /files\[0\]\.arch/);
  for (const filename of [undefined, "", ".", "..", ".hidden", "a/b", "../x", "a\\b", "a b", "a\n", "x".repeat(256)]) rejects(withFile("filename", filename), /files\[0\]\.filename/);
  for (const sha256 of [undefined, "", "a".repeat(63), "A".repeat(64), "g".repeat(64), `sha256:${SHA_A}`]) rejects(withFile("sha256", sha256), /files\[0\]\.sha256/);
  for (const size of [undefined, 0, -1, 1.5, "1000", Number.MAX_SAFE_INTEGER + 1]) rejects(withFile("size", size), /files\[0\]\.size/);
});

test("os と arch の組、filename の重複を拒む", () => {
  const sameTarget = good();
  (sameTarget.files[1] as Loose).arch = "x64";
  rejects(sameTarget, /linux\/x64 の file が複数/);
  const sameName = good();
  (sameName.files[1] as Loose).filename = (sameName.files[0] as Loose).filename;
  rejects(sameName, /同じ filename/);
});

test("os と arch で file を選ぶ。無ければ拒む", () => {
  const m = parseUpdateManifest(JSON.stringify(good()));
  assert.equal(selectUpdateFile(m, "linux", "arm64").sha256, SHA_B);
  assert.throws(() => selectUpdateFile(m, "darwin", "arm64"), UpdateManifestError);
  assert.throws(() => selectUpdateFile(m, "linux", "riscv64"), /linux\/riscv64 の file が無い/);
});

test("artifact の byte 数と sha256 を manifest と照らす", () => {
  const file = selectUpdateFile(parseUpdateManifest(JSON.stringify(good())), "linux", "x64");
  checkArtifact(file, { size: 1000, sha256: SHA_A });
  checkArtifact(file, { size: 1000, sha256: SHA_A.toUpperCase() });
  assert.throws(() => checkArtifact(file, { size: 999, sha256: SHA_A }), /byte 数/);
  assert.throws(() => checkArtifact(file, { size: 1000, sha256: SHA_B }), /sha256/);
});
