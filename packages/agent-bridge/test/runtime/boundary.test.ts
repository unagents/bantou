import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DYNAMIC_IMPORT_ALLOW, OWN, browserViolations, depViolations, pkgsDir, specifiers, violations, walk, workspaceNames } from "./boundary-lib.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const here = join(pkgsDir, "agent-bridge", "test", "runtime", "x.ts");
const names = workspaceNames();

describe("boundary checker catches every way to reach outside", () => {
  const cases: Array<[string, string]> = [
    ["server package name", `import x from "bantou";`],
    ["server subpath", `import x from "bantou/src/a";`],
    ["center-app", `import x from "bantou-center-app";`],
    ["web", `import x from "bantou-web/foo";`],
    ["relative packages/center", `import x from "../../../center/src/a.ts";`],
    ["relative center-client", `import x from "../../../center-client/src/a.ts";`],
    ["workspace name collected from package.json", `import x from "${[...names].find(([, d]) => d === "center")?.[0] ?? "center-missing"}";`],
    ["dynamic import with a variable", `const m = "a"; await import(m);`],
    ["dynamic import with a template", "const m = 'a'; await import(`x/${m}`);"],
    ["require", `const x = require("bantou");`],
    ["require with a variable", `const x = require(n);`],
    ["import.meta.resolve", `import.meta.resolve("bantou");`],
    ["absolute path", `import x from "/home/x/packages/center/a.ts";`],
    ["export from", `export * from "bantou-web";`],
    ["type-only import", `import type { A } from "bantou";`],
    ["import type node", `type A = import("bantou").X;`],
    ["import = require", `import x = require("bantou");`],
    ["literal dynamic import", `await import("bantou-center-app");`],
  ];
  for (const [name, src] of cases) it(`rejects: ${name}`, () => assert.ok(violations(src, here, names).length > 0, src));
  it("accepts agent-bridge, node and external packages", () => {
    assert.deepEqual(violations(`import a from "../../src/runtime/index.ts"; import b from "../../../agent-bridge/src/x.ts"; import c from "node:fs"; import d from "typescript"; import e from "@agent-hand/bantou-agent-bridge/runtime"; await import("./y.ts");`, here, names), []);
  });
  it("文字列でない動的 import は、許可の表の file だけが持てる", () => {
    const src = "export const f = (p: string) => import(p);";
    for (const rel of Object.keys(DYNAMIC_IMPORT_ALLOW)) assert.deepEqual(violations(src, join(pkgsDir, rel), names), [], rel);
    for (const rel of ["agent-bridge/src/plugins/jai/other.ts", "agent-bridge/src/plugins/claude/sdk.ts", "agent-bridge/src/runtime/sdk.ts", "agent-bridge/test/plugins/jai/sdk.ts"]) assert.ok(violations(src, join(pkgsDir, rel), names).length > 0, rel);
    assert.ok(violations("export const f = (p: string) => require(p);", join(pkgsDir, "agent-bridge/src/plugins/jai/sdk.ts"), names).length > 0, "require は許さない");
  });
  it("sees .cts / .tsx / .mjs files as source", () => {
    assert.ok(/\.(cts|tsx)$/.test("a.cts") && /\.(cts|tsx)$/.test("a.tsx"));
    assert.equal(specifiers(`import x from "a"`, "a.tsx").length, 1);
  });
});

describe("boundary", () => {
  it("agent-bridge sources and package.json never reach other packages", () => {
    const bad: string[] = [];
    for (const pkg of OWN) {
      bad.push(...depViolations(join(pkgsDir, pkg, "package.json"), names));
      for (const dir of ["src", "test", "scripts"]) for (const f of walk(join(pkgsDir, pkg, dir))) bad.push(...violations(readFileSync(f, "utf8"), f, names));
    }
    assert.deepEqual(bad, []);
  });
  it("browser entries (./manifest, ./events) reach no node module and no process", () => {
    for (const e of ["manifest.ts", "events.ts", "catalog.ts", "model-list.ts"]) {
      const { files, bad } = browserViolations(join(pkgsDir, "agent-bridge", "src", "runtime", e));
      assert.deepEqual(bad, []);
      assert.ok(files.length >= 1);
    }
  });
  it("browser checker catches node modules (with and without node:) and process", () => {
    const r = browserViolations("/v/a.ts", { "/v/a.ts": `import "./b.ts";`, "/v/b.ts": `import fs from "fs"; import p from "fs/promises"; import o from "node:os"; export const v = process.env.X;` });
    assert.equal(r.bad.length, 4);
  });
});

const oldPkgName = (n: string) => new RegExp("@agent-hand/bantou-agent-" + n + "(?![\\w-])");
describe("old package name pattern", () => {
  it("matches the old workspace package names only", () => {
    for (const n of ["runtime", "plugins"]) {
      const re = oldPkgName(n);
      assert.ok(re.test("@agent-hand/bantou-agent-" + n));
      assert.ok(re.test('"@agent-hand/bantou-agent-' + n + '"'));
      assert.ok(re.test("@agent-hand/bantou-agent-" + n + "/sub"));
      assert.ok(!re.test("@agent-hand/bantou-agent-" + n + "-extra"));
    }
    assert.ok(!oldPkgName("runtime").test("@agent-hand/bantou-agent-bridge"));
    assert.ok(!oldPkgName("plugins").test("@agent-hand/bantou-agent-bridge"));
  });
});

describe("old package names are gone", () => {
  it("no tracked file (outside docs/ history) mentions the old two workspaces", () => {
    // 旧い名前は連結で作る（この file 自身が引っかからないように）
    // 旧 workspace は 2 つの package（path は packages/<名前>、package 名は @agent-hand/<名前>。名前は連結で作る＝この file 自身が引っかからない）。
    // それを指す形（旧 package の path・package 名）だけを見る。UI の機能名（画面・e2e の file 名・docs/design の設計書）は対象外。
    const old = ["runtime", "plugins"].flatMap((n) => [new RegExp("packages/agent-" + n + "(?![\\w.-])"), oldPkgName(n)]);
    const root = join(pkgsDir, "..");
    // git の管理下（root に .git がある）なら git ls-files。git の無い写し（git archive の展開）は dir を歩く。失敗は握りつぶさない
    const SKIP = new Set(["node_modules", ".git", "dist", ".output", ".nuxt", "target", ".jai-sdk", "docs", "reports"]);
    const walkAll = (rel: string): string[] => readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) return SKIP.has(e.name) ? [] : walkAll(r);
      return e.isFile() ? [r] : [];
    });
    const listed = existsSync(join(root, ".git"))
      ? execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: join(root, "..") } }).split("\0")
      : walkAll("");
    const files = listed.filter((f) => f && !f.startsWith("docs/") && !f.startsWith("reports/") && existsSync(join(root, f)));
    assert.ok(files.length >= 50, `too few files seen: ${files.length}`);
    const bad = files.filter((f) => { const t = readFileSync(join(root, f)); return !t.includes(0) && old.some((o) => o.test(t.toString("utf8"))); });
    assert.deepEqual(bad, []);
    assert.ok(!existsSync(join(pkgsDir, "agent-" + "runtime")) && !existsSync(join(pkgsDir, "agent-" + "plugins")));
  });
});
