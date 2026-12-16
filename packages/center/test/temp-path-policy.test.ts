import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { mkdtempSync, rmSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { judgeTool } from "../src/temp/tool-gate.js";

const root = mkdtempSync(join(process.cwd(), ".pp-test-"));
const state = join(root, "state");
const proj = join(root, "proj");
mkdirSync(state);
mkdirSync(proj);
writeFileSync(join(state, "tok.json"), "x");
writeFileSync(join(proj, "a.ts"), "x");
symlinkSync(state, join(proj, "link"));
after(() => rmSync(root, { recursive: true, force: true }));
const o = { stateDir: state, cwd: proj };
const d = (n: string, i: unknown) => judgeTool(n, i, o).decision;

describe("tool-gate: Bash", () => {
  test("sandbox 解除・裏で流す・知らない引数", () => {
    assert.equal(d("Bash", { command: "ls", dangerouslyDisableSandbox: true }), "deny");
    assert.equal(d("Bash", { command: "ls", run_in_background: true }), "deny");
    assert.equal(d("Bash", { command: "ls", foo: 1 }), "ask");
    assert.equal(d("Bash", { command: "ls" }), "allow");
  });
});
describe("tool-gate: path", () => {
  test("普通の file は allow", () => {
    assert.equal(d("Read", { file_path: join(proj, "a.ts") }), "allow");
    assert.equal(d("Read", { file_path: "a.ts" }), "allow");
    assert.equal(d("Grep", { pattern: "x", path: proj, glob: "*.ts" }), "allow");
  });
  test("state dir・symlink・.. は deny", () => {
    assert.equal(d("Read", { file_path: join(state, "tok.json") }), "deny");
    assert.equal(d("Read", { file_path: "../state/tok.json" }), "deny");
    assert.equal(d("Read", { file_path: "link/tok.json" }), "deny");
    assert.equal(d("LS", { path: state }), "deny");
  });
  test("/proc の environ・mem は deny", () => {
    assert.equal(d("Read", { file_path: "/proc/self/environ" }), "deny");
    assert.equal(d("Read", { file_path: "/proc/1/mem" }), "deny");
  });
  test("秘密の file・広い探索・glob は ask", () => {
    assert.equal(d("Read", { file_path: join(proj, ".env") }), "ask");
    assert.equal(d("Read", { file_path: "~/.ssh/id_rsa" }), "ask");
    assert.equal(d("Glob", { pattern: "/home/*/.ssh/*" }), "ask");
    assert.equal(d("Grep", { pattern: "x", path: proj, glob: "**/.env" }), "ask");
    assert.equal(d("Grep", { pattern: "x", path: root }), "ask");
    assert.equal(d("Glob", { pattern: "**/*.ts", path: root }), "ask");
  });
});
describe("tool-gate: WebFetch", () => {
  test("scheme・link-local・metadata", () => {
    assert.equal(d("WebFetch", { url: "https://example.com/" }), "allow");
    assert.equal(d("WebFetch", { url: "file:///etc/passwd" }), "deny");
    assert.equal(d("WebFetch", { url: "http://169.254.169.254/latest" }), "deny");
    assert.equal(d("WebFetch", { url: "http://2852039166/" }), "deny");
    assert.equal(d("WebFetch", { url: "http://metadata.google.internal/" }), "deny");
  });
});
