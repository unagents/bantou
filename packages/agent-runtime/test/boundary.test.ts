import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const pkgs = join(import.meta.dirname, "..", "..");
const FORBIDDEN = /(?:from|import)\s*\(?\s*["'](?:@agent-hand\/bantou-center|bantou-center-client|@agent-hand\/bantou-server|bantou-server|bantou-ui|@agent-hand\/bantou-ui|bantou-desktop|(?:\.\.\/)+(?:center|server|ui|desktop)(?:\/|["']))/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : /\.(ts|mts|js|mjs)$/.test(n) ? [p] : [];
  });
}

describe("boundary", () => {
  it("agent-runtime / agent-plugins never import center / server / ui / desktop (type-only too)", () => {
    for (const pkg of ["agent-runtime", "agent-plugins"]) {
      for (const f of [...walk(join(pkgs, pkg, "src")), ...walk(join(pkgs, pkg, "test")).filter((x) => !x.endsWith("boundary.test.ts"))]) {
        assert.ok(!FORBIDDEN.test(readFileSync(f, "utf8")), `forbidden import in ${f}`);
      }
    }
  });
  it("manifest.ts stays browser-safe (no node: imports)", () => {
    const src = readFileSync(join(pkgs, "agent-runtime", "src", "manifest.ts"), "utf8") + readFileSync(join(pkgs, "agent-runtime", "src", "events.ts"), "utf8") + readFileSync(join(pkgs, "agent-runtime", "src", "catalog.ts"), "utf8") + readFileSync(join(pkgs, "agent-runtime", "src", "model-list.ts"), "utf8");
    assert.ok(!/["']node:/.test(src));
  });
});
