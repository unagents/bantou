import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  checkRevision, catalogContentEquals, executionSettingsProblems, isCompatibleContract, isStableVersion, isTargetId, nextCatalogRevision,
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
  test("cli-adapter manifest carries cliName", () => {
    const r = validateManifestV1(load("manifest.valid.cli-adapter.json"));
    assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
    assert.equal(r.value.entrypoint.cliName, "claude");
    for (const bad of ["a/b", "..", ".", "a b", "", "a\\b", "-x"]) {
      const m = load("manifest.valid.cli-adapter.json");
      m.entrypoint.cliName = bad;
      assert.ok(!validateManifestV1(m).ok, `cliName ${JSON.stringify(bad)} must be rejected`);
    }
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
    assert.equal(r.value.plugins[0]!.source.type === "npm" && r.value.plugins[0]!.source.package, "@acme/example-agent");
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
  test("normalization is idempotent; gitea needs host", () => {
    for (const s of [
      { type: "npm", registry: "github-packages", package: "@Acme/X" },
      { type: "npm", registry: "gitea-packages", host: "Git.Example.com", package: "@a/b" },
      { type: "release", provider: "gitea", host: "git.example.com", repo: "Acme/X", tagPrefix: "" },
      { type: "release", provider: "github", repo: "Acme/X" },
    ]) {
      const r = normalizeSource(s);
      assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
      const r2 = normalizeSource(r.value);
      assert.ok(r2.ok);
      assert.deepEqual(r2.value, r.value);
    }
    assert.ok(!normalizeSource({ type: "npm", registry: "gitea-packages", package: "@a/b" }).ok);
    assert.ok(!normalizeSource({ type: "npm", registry: "npmjs", host: "x.com", package: "@a/b" }).ok);
    assert.ok(!normalizeSource({ type: "release", provider: "github", repo: "a/b", host: "https://evil" }).ok);
    assert.ok(!normalizeSource({ type: "git", url: "https://x" }).ok);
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
    for (const k of ["apiKey", "api_key", "api-key", "accessToken", "authToken", "password", "passwd", "clientSecret", "secret", "credentials", "privateKey", "accessTokens", "apiTokens", "apiKeys", "passwords", "secrets", "privateKeys", "api_keys"]) {
      assert.ok(text(exec({ [k]: "x" })).includes("secret-like names"), k);
    }
  });
  test("ordinary keys are not rejected as secrets", () => {
    for (const k of ["maxTokens", "maxOutputTokens", "contextTokens", "tokenCount", "tokenLimit", "author", "authorName", "tokenizer", "authority", "keyboardLayout"]) {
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
    const s = JSON.stringify(normalizeSource({ type: "npm", registry: "https://r.example", package: "p", toString: 1 } as never));
    assert.ok(!s.includes("function"), s);
  });
});
