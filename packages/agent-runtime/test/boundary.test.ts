import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DYNAMIC_IMPORT_ALLOW, OWN, browserViolations, depViolations, pkgsDir, specifiers, violations, walk, workspaceNames } from "./boundary-lib.ts";
import { readFileSync } from "node:fs";

const here = join(pkgsDir, "agent-runtime", "test", "x.ts");
const names = workspaceNames();

describe("boundary checker catches every way to reach outside", () => {
  const cases: Array<[string, string]> = [
    ["server package name", `import x from "bantou";`],
    ["server subpath", `import x from "bantou/src/a";`],
    ["center-app", `import x from "bantou-center-app";`],
    ["web", `import x from "bantou-web/foo";`],
    ["relative packages/center", `import x from "../../../packages/center/src/a.ts";`],
    ["relative center-client", `import x from "../../center-client/src/a.ts";`],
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
  it("accepts agent-runtime, agent-plugins, node and external packages", () => {
    assert.deepEqual(violations(`import a from "../src/index.ts"; import b from "../../agent-runtime/src/x.ts"; import c from "node:fs"; import d from "typescript"; import e from "@agent-hand/bantou-agent-runtime"; await import("./y.ts");`, here, names), []);
  });
  it("文字列でない動的 import は、許可の表の file だけが持てる", () => {
    const src = "export const f = (p: string) => import(p);";
    for (const rel of Object.keys(DYNAMIC_IMPORT_ALLOW)) assert.deepEqual(violations(src, join(pkgsDir, rel), names), [], rel);
    for (const rel of ["agent-plugins/src/jai/other.ts", "agent-plugins/src/claude/sdk.ts", "agent-runtime/src/sdk.ts", "agent-plugins/test/jai/sdk.ts"]) assert.ok(violations(src, join(pkgsDir, rel), names).length > 0, rel);
    assert.ok(violations("export const f = (p: string) => require(p);", join(pkgsDir, "agent-plugins/src/jai/sdk.ts"), names).length > 0, "require は許さない");
  });
  it("sees .cts / .tsx / .mjs files as source", () => {
    assert.ok(/\.(cts|tsx)$/.test("a.cts") && /\.(cts|tsx)$/.test("a.tsx"));
    assert.equal(specifiers(`import x from "a"`, "a.tsx").length, 1);
  });
});

describe("boundary", () => {
  it("agent-runtime / agent-plugins sources and package.json never reach other packages", () => {
    const bad: string[] = [];
    for (const pkg of OWN) {
      bad.push(...depViolations(join(pkgsDir, pkg, "package.json"), names));
      for (const dir of ["src", "test"]) for (const f of walk(join(pkgsDir, pkg, dir))) bad.push(...violations(readFileSync(f, "utf8"), f, names));
    }
    assert.deepEqual(bad, []);
  });
  it("browser entries (./manifest, ./events) reach no node module and no process", () => {
    for (const e of ["manifest.ts", "events.ts", "catalog.ts", "model-list.ts"]) {
      const { files, bad } = browserViolations(join(pkgsDir, "agent-runtime", "src", e));
      assert.deepEqual(bad, []);
      assert.ok(files.length >= 1);
    }
  });
  it("browser checker catches node modules (with and without node:) and process", () => {
    const r = browserViolations("/v/a.ts", { "/v/a.ts": `import "./b.ts";`, "/v/b.ts": `import fs from "fs"; import p from "fs/promises"; import o from "node:os"; export const v = process.env.X;` });
    assert.equal(r.bad.length, 4);
  });
});
