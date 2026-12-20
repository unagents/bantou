import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { it } from "node:test";
import { builtinPlugins } from "../src/index.ts";

it("plugin places exist and registry list is empty for now", () => {
  for (const d of ["claude", "codex", "jai"]) assert.ok(existsSync(join(import.meta.dirname, "..", "src", d)));
  assert.deepEqual(builtinPlugins, []);
});

/** 文字列でない動的 import（= 非公開の SDK を、置き場の path から読む口になり得る物）を許す file と理由。ほかに足すと落ちる。 */
export const DYNAMIC_IMPORT_ALLOW: Readonly<Record<string, string>> = {
  "agent-plugins/src/jai/sdk.ts": "実行子だけが、置き場の SDK を path から動的に読む唯一の口（static import も bundle への取り込みも無い）",
};

const isDynamic = (text: string): boolean => [...text.matchAll(/\bimport\(\s*([^]{0,200})/g)].some((m) => !/^("[^"]*"|'[^']*'|`[^`$]*`)\s*[,)]/.test(m[1]));

/** `import(` の引数が文字列 literal でない行を持つ file（root からの相対）を返す。 */
export function findDynamicImports(root: string, exts = /\.(ts|tsx|mts|mjs|js)$/): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (exts.test(e.name) && isDynamic(readFileSync(p, "utf8"))) out.push(relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}

it("文字列でない動的 import は、許可の表の file だけに在る", () => {
  const pkgs = join(import.meta.dirname, "..", "..");
  const srcDirs = readdirSync(pkgs, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(pkgs, d.name, "src"))).map((d) => join(pkgs, d.name, "src"));
  const found = srcDirs.flatMap((d) => findDynamicImports(d).map((f) => relative(pkgs, join(d, f)).split(sep).join("/")));
  assert.deepEqual(found, Object.keys(DYNAMIC_IMPORT_ALLOW).sort());
});

it("許可の表に無い所へ足すと検査が落ちる", () => {
  const d = mkdtempSync(join(import.meta.dirname, ".tmp-boundary-"));
  try {
    writeFileSync(join(d, "ok.ts"), 'export const a = () => import("./x.js");\n');
    assert.deepEqual(findDynamicImports(d), []);
    writeFileSync(join(d, "bad.ts"), "export const b = (p: string) => import(p);\n");
    writeFileSync(join(d, "bad2.ts"), "export const c = (p: string) => import(`${p}/x`);\n");
    assert.deepEqual(findDynamicImports(d), ["bad.ts", "bad2.ts"]);
    assert.ok(findDynamicImports(d).some((f) => !(`agent-plugins/src/${f}` in DYNAMIC_IMPORT_ALLOW)));
  } finally { rmSync(d, { recursive: true, force: true }); }
});
