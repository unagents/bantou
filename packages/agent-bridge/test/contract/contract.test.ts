import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  artifactIdProblem, checkRevision, catalogContentEquals, executionSettingsProblems, isCompatibleContract, isStableVersion, isTargetId, nextCatalogRevision,
  normalizeManifestV1, normalizeSource, validateCatalogV1, validateExecution, validateManifestV1,
} from "../../src/contract/index.ts";

const dir = join(import.meta.dirname, "fixtures");
const load = (n: string) => JSON.parse(readFileSync(join(dir, n), "utf8"));
const invalid = (prefix: string) => readdirSync(dir).filter((f) => f.startsWith(`${prefix}.invalid.`)).sort();

describe("manifest v1", () => {
  test("valid passes and normalization is idempotent", () => {
    const r = validateManifestV1(load("manifest.valid.json"));
    assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
    const n = normalizeManifestV1(r.value);
    assert.deepEqual(n.targets, ["darwin-arm64", "linux-x64-gnu"]);
    assert.deepEqual(normalizeManifestV1(n), n);
  });
  for (const f of invalid("manifest")) {
    test(`rejects ${f}`, () => {
      const { why, input } = load(f);
      const r = validateManifestV1(input);
      assert.ok(!r.ok, "must be rejected");
      assert.ok(r.problems.some((x) => x.toLowerCase().includes(String(why).toLowerCase())), `${why} not in ${JSON.stringify(r.problems)}`);
    });
  }
});

describe("catalog v1", () => {
  test("valid passes, is normalized, and normalization is idempotent", () => {
    const r = validateCatalogV1(load("catalog.valid.json"));
    assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
    assert.deepEqual(r.value.plugins.map((p) => p.pluginId), ["example-agent", "zeta"]);
    assert.equal(r.value.plugins[0]!.source.url, "https://example.test/example-agent/versions.json");
    assert.equal(r.value.plugins[1]!.artifacts[0]!.sha256, "a".repeat(64));
    const again = validateCatalogV1(r.value);
    assert.ok(again.ok);
    assert.deepEqual(again.value, r.value);
  });
  for (const f of invalid("catalog")) {
    test(`rejects ${f}`, () => {
      const { why, input } = load(f);
      const r = validateCatalogV1(input);
      assert.ok(!r.ok, "must be rejected");
      assert.ok(r.problems.some((x) => x.toLowerCase().includes(String(why).toLowerCase())), `${why} not in ${JSON.stringify(r.problems)}`);
    });
  }
  test("revision: same content keeps it, change bumps, regression detected", () => {
    const a = validateCatalogV1(load("catalog.valid.json"));
    assert.ok(a.ok);
    const reordered = validateCatalogV1({ ...load("catalog.valid.json"), revision: 99, plugins: [...load("catalog.valid.json").plugins].reverse() });
    assert.ok(reordered.ok);
    assert.ok(catalogContentEquals(a.value, reordered.value));
    assert.equal(nextCatalogRevision(a.value, reordered.value), 3);
    const changed = structuredClone(a.value);
    changed.plugins[0]!.enabled = false;
    assert.ok(!catalogContentEquals(a.value, changed));
    assert.equal(nextCatalogRevision(a.value, changed), 4);
    const known = { catalogId: "cat-1", revision: 3 };
    assert.equal(checkRevision(known, a.value, a.value), "same");
    assert.equal(checkRevision(known, { ...a.value, revision: 2 }), "regressed");
    assert.equal(checkRevision(known, { ...a.value, revision: 4 }), "advanced");
    assert.equal(checkRevision(known, { ...changed, revision: 3 }, a.value), "conflict");
    assert.equal(checkRevision(known, { ...a.value, catalogId: "other" }), "catalog-id-changed");
  });
});

describe("source", () => {
  test("one HTTPS version-list URL only: idempotent; no http, credentials, query, fragment, npm or release forms", () => {
    const r = normalizeSource({ type: "https", url: "HTTPS://Example.COM/a/versions.json" });
    assert.ok(r.ok);
    assert.deepEqual(r.value, { type: "https", url: "https://example.com/a/versions.json" });
    assert.deepEqual(normalizeSource(r.value), r);
    for (const bad of [
      { type: "https", url: "http://x.example/v.json" },
      { type: "https", url: "https://u:p@x.example/v.json" },
      { type: "https", url: "https://x.example/v.json?token=a" },
      { type: "https", url: "https://x.example/v.json#f" },
      { type: "https", url: "https://x.example/v.json?" },
      { type: "https", url: "https://x.example/v.json#" },
      { type: "https", url: "nope" },
      { type: "https", url: "https://x.example/v.json", branch: "main" },
      { type: "npm", registry: "npmjs", package: "@a/b" },
      { type: "release", provider: "github", repo: "a/b" },
    ]) assert.ok(!normalizeSource(bad).ok, JSON.stringify(bad));
  });
});

describe("execution vs manifest", () => {
  test("settings must follow the manifest schema", () => {
    const m = validateManifestV1(load("manifest.valid.json"));
    assert.ok(m.ok);
    const ok = validateExecution({ modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1, settings: { effort: "low" } });
    assert.ok(ok.ok);
    assert.deepEqual(executionSettingsProblems(ok.value, m.value), []);
    const badType = validateExecution({ modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1, settings: { effort: "extreme", unknownKey: 1 } });
    assert.ok(badType.ok);
    assert.equal(executionSettingsProblems(badType.value, m.value).length, 2);
  });
});

describe("helpers", () => {
  test("target ids, stability, compatibility", () => {
    for (const t of ["linux-x64-gnu", "linux-arm64-musl", "darwin-arm64", "win32-x64"]) assert.ok(isTargetId(t), t);
    for (const t of ["linux-x64", "darwin-arm64-gnu", "plan9-x64", "linux-x64-glibc"]) assert.ok(!isTargetId(t), t);
    assert.ok(isStableVersion("1.0.0") && !isStableVersion("1.0.0-rc.1"));
    assert.ok(isCompatibleContract("1.4.2") && !isCompatibleContract("2.0.0"));
  });
});

describe("secret detection (word-based)", () => {
  const exec = (settings: Record<string, unknown>) => validateExecution({ modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1, settings });
  const text = (r: ReturnType<typeof validateExecution>) => JSON.stringify(!r.ok && r.problems);
  test("secret-like keys are rejected", () => {
    for (const k of ["apiKey", "api_key", "api-key", "accessToken", "authToken", "password", "passwd", "clientSecret", "secret", "credentials", "privateKey", "accessTokens", "apiTokens", "apiKeys", "passwords", "secrets", "privateKeys", "api_keys", "accessKey", "access_key", "access-key", "accessKeys", "access_keys", "privatekey", "private_key", "awsAccessKey"]) {
      assert.ok(text(exec({ [k]: "x" })).includes("secret-like names"), k);
    }
  });
  test("ordinary keys are not rejected as secrets", () => {
    for (const k of ["maxTokens", "maxOutputTokens", "contextTokens", "tokenCount", "tokenLimit", "author", "authorName", "tokenizer", "authority", "keyboardLayout", "accessLevel", "accessible", "keyName"]) {
      assert.ok(!text(exec({ [k]: "x" })).includes("secret-like"), k);
    }
  });
  test("secret-like values are rejected, hyphenated words are not", () => {
    assert.ok(text(exec({ a: "sk-" + "a".repeat(20) })).includes("looks like a secret"));
    assert.ok(text(exec({ a: "ghp_" + "a".repeat(36) })).includes("looks like a secret"));
    assert.ok(text(exec({ a: "AKIA" + "A".repeat(16) })).includes("looks like a secret"));
    assert.ok(text(exec({ a: "npm_" + "a".repeat(36) })).includes("looks like a secret"));
    for (const v of ["task-runner-config-default", "risk-assessment-level-high", "ask-" + "b".repeat(20)]) {
      assert.ok(!text(exec({ a: v })).includes("looks like a secret"), v);
    }
  });
  test("prototype keys are not treated as forbidden entries", () => {
    const r = validateExecution({ modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1, constructor: 1, toString: 1 } as never);
    assert.ok(!text(r).includes("function"), text(r));
    const s = JSON.stringify(normalizeSource({ type: "https", url: "https://r.example/v.json", toString: 1 } as never));
    assert.ok(!s.includes("function"), s);
  });
});

describe("artifactId", () => {
  test("absolute must start with https:// and have a host, no userinfo", () => {
    for (const v of ["https:foo", "https:/foo", "https:\\\\h/a", "HTTPS://h/a.tar.gz", "https://", "https://[bad", "https://h:99999/a", "https://u:p@h/a", "//h/a", "http://h/a"]) {
      assert.notEqual(artifactIdProblem(v), null, v);
    }
    for (const v of ["https://h/a.tar.gz", "a.tar.gz", "../x/a.tgz", "dir/a.tgz"]) assert.equal(artifactIdProblem(v), null, v);
  });
});
