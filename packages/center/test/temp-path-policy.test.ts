import { afterAll, describe, expect, test } from "bun:test";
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
afterAll(() => rmSync(root, { recursive: true, force: true }));
const o = { stateDir: state, cwd: proj };
const d = (n: string, i: unknown) => judgeTool(n, i, o).decision;

describe("tool-gate: Bash", () => {
  test("sandbox 解除・裏で流す・知らない引数", () => {
    expect(d("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBe("deny");
    expect(d("Bash", { command: "ls", run_in_background: true })).toBe("deny");
    expect(d("Bash", { command: "ls", foo: 1 })).toBe("ask");
    expect(d("Bash", { command: "ls" })).toBe("allow");
  });
});
describe("tool-gate: path", () => {
  test("普通の file は allow", () => {
    expect(d("Read", { file_path: join(proj, "a.ts") })).toBe("allow");
    expect(d("Read", { file_path: "a.ts" })).toBe("allow");
    expect(d("Grep", { pattern: "x", path: proj, glob: "*.ts" })).toBe("allow");
  });
  test("state dir・symlink・.. は deny", () => {
    expect(d("Read", { file_path: join(state, "tok.json") })).toBe("deny");
    expect(d("Read", { file_path: "../state/tok.json" })).toBe("deny");
    expect(d("Read", { file_path: "link/tok.json" })).toBe("deny");
    expect(d("LS", { path: state })).toBe("deny");
  });
  test("/proc の environ・mem は deny", () => {
    expect(d("Read", { file_path: "/proc/self/environ" })).toBe("deny");
    expect(d("Read", { file_path: "/proc/1/mem" })).toBe("deny");
  });
  test("秘密の file・広い探索・glob は ask", () => {
    expect(d("Read", { file_path: join(proj, ".env") })).toBe("ask");
    expect(d("Read", { file_path: "~/.ssh/id_rsa" })).toBe("ask");
    expect(d("Glob", { pattern: "/home/*/.ssh/*" })).toBe("ask");
    expect(d("Grep", { pattern: "x", path: proj, glob: "**/.env" })).toBe("ask");
    expect(d("Grep", { pattern: "x", path: root })).toBe("ask");
    expect(d("Glob", { pattern: "**/*.ts", path: root })).toBe("ask");
  });
});
describe("tool-gate: WebFetch", () => {
  test("scheme・link-local・metadata", () => {
    expect(d("WebFetch", { url: "https://example.com/" })).toBe("allow");
    expect(d("WebFetch", { url: "file:///etc/passwd" })).toBe("deny");
    expect(d("WebFetch", { url: "http://169.254.169.254/latest" })).toBe("deny");
    expect(d("WebFetch", { url: "http://2852039166/" })).toBe("deny");
    expect(d("WebFetch", { url: "http://metadata.google.internal/" })).toBe("deny");
  });
});
