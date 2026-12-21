import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

export const pkgsDir = join(import.meta.dirname, "..", "..", "..");
export const OWN = ["agent-bridge"];
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };

/** workspace の package.json（packages/* と root）から名前を集める。 */
export function workspaceNames(): Map<string, string> {
  const m = new Map<string, string>();
  for (const d of readdirSync(pkgsDir)) {
    const f = join(pkgsDir, d, "package.json");
    if (existsSync(f)) { const n = readJson(f).name; if (n) m.set(n, d); }
  }
  const root = join(pkgsDir, "..", "package.json");
  if (existsSync(root)) { const n = readJson(root).name; if (n) m.set(n, "<root>"); }
  return m;
}

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(n) ? [p] : [];
  });
}

export type Spec = { spec: string | null; kind: string; line: number };
/** 構文木から import / export from / import() / require / import.meta.resolve / import x = require() の指定子を全部取る。文字列でない物は spec=null。 */
export function specifiers(source: string, fileName = "x.ts"): Spec[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const out: Spec[] = [];
  const lit = (n: ts.Node | undefined): string | null => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
  const add = (n: ts.Node, kind: string, arg: ts.Node | undefined) => out.push({ spec: lit(arg), kind, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
  const visit = (n: ts.Node) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) add(n, "import-export", n.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) add(n, "import=", n.moduleReference.expression);
    else if (ts.isImportTypeNode(n)) add(n, "import-type", ts.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined);
    else if (ts.isCallExpression(n)) {
      const c = n.expression;
      if (c.kind === ts.SyntaxKind.ImportKeyword) add(n, "dynamic-import", n.arguments[0]);
      else if (ts.isIdentifier(c) && c.text === "require") add(n, "require", n.arguments[0]);
      else if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === "require" && c.name.text === "resolve") add(n, "require.resolve", n.arguments[0]);
      else if (ts.isPropertyAccessExpression(c) && c.name.text === "resolve" && ts.isMetaProperty(c.expression)) add(n, "import.meta.resolve", n.arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export const isBuiltin = (s: string) => { const b = s.replace(/^node:/, ""); return s.startsWith("node:") || builtinModules.includes(b) || builtinModules.includes(b.split("/")[0]); };
const pkgOf = (s: string) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]);
const inOwn = (abs: string) => OWN.some((o) => { const r = join(pkgsDir, o); return abs === r || abs.startsWith(r + sep); });

/**
 * 文字列でない動的 import を許す file（packages/ からの相対）と理由。ここが唯一の許可の表で、ほかの file に足すと境界の検査が落ちる。
 * （require・import.meta.resolve の文字列でない指定子は、この表でも許さない）
 */
export const DYNAMIC_IMPORT_ALLOW: Readonly<Record<string, string>> = {
  "agent-bridge/src/loader/index.ts": "共通ローダーだけが、検証済みパックの入口を file: URL にして起動時に import() する口（先取り・配置は import しない）",
  "agent-bridge/test/loader/loader.test.ts": "ローダーの test が、fixture の pack（作業 dir の中）を実 file の URL で読む",
  "agent-bridge/src/plugins/jai/sdk.ts": "実行子だけが、置き場の SDK を path から動的に読む唯一の口（static import も bundle への取り込みも無い）",
};

/** 境界の違反。解決先が agent-bridge・外の package 以外なら違反。 */
export function violations(source: string, file: string, names = workspaceNames(), extraForbidden: string[] = ["bantou", "bantou-center-app", "bantou-web"]): string[] {
  const own = new Set(OWN.map((o) => [...names].find(([, d]) => d === o)?.[0]).filter(Boolean) as string[]);
  const bad: string[] = [];
  for (const { spec, kind, line } of specifiers(source, file)) {
    const where = `${file}:${line} ${kind}`;
    if (spec === null && kind === "dynamic-import" && Object.hasOwn(DYNAMIC_IMPORT_ALLOW, relative(pkgsDir, file).split(sep).join("/"))) continue;
    if (spec === null) { if (kind === "dynamic-import" || kind === "require" || kind === "require.resolve" || kind === "import.meta.resolve") bad.push(`${where}: non-literal specifier`); continue; }
    if (spec.startsWith(".") || spec.startsWith("/")) {
      const abs = resolve(dirname(file), spec);
      if (!inOwn(abs)) bad.push(`${where}: ${spec} resolves outside agent-bridge`);
    } else if (/^[a-zA-Z]:[\\/]/.test(spec)) bad.push(`${where}: absolute path ${spec}`);
    else if (!isBuiltin(spec)) {
      const p = pkgOf(spec);
      if ((names.has(p) && !own.has(p)) || extraForbidden.includes(p)) bad.push(`${where}: workspace package ${p}`);
    }
  }
  return bad;
}

export function depViolations(pkgJson: string, names = workspaceNames()): string[] {
  const j = readJson(pkgJson);
  const own = new Set(OWN.map((o) => [...names].find(([, d]) => d === o)?.[0]));
  const bad: string[] = [];
  for (const f of [j.dependencies, j.devDependencies, j.peerDependencies, j.optionalDependencies]) for (const d of Object.keys(f ?? {})) if ((names.has(d) && !own.has(d)) || ["bantou", "bantou-center-app", "bantou-web"].includes(d)) bad.push(`${pkgJson}: depends on ${d}`);
  return bad;
}

/** entry から相対 import を辿り、node の module と `process.` を探す（browser から読める事）。 */
export function browserViolations(entry: string, files: Record<string, string> | null = null): { files: string[]; bad: string[] } {
  const seen = new Set<string>();
  const bad: string[] = [];
  const todo = [entry];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = files ? files[f] : readFileSync(f, "utf8");
    for (const { spec, kind, line } of specifiers(src, f)) {
      if (spec === null) { bad.push(`${f}:${line} non-literal ${kind}`); continue; }
      if (isBuiltin(spec)) bad.push(`${f}:${line} node module ${spec}`);
      else if (spec.startsWith(".")) { const t = resolve(dirname(f), spec); if (files ? t in files : existsSync(t)) todo.push(t); else bad.push(`${f}:${line} unresolved ${spec}`); }
    }
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n) && (n.text === "process" || n.text === "Buffer") && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !ts.isTypeReferenceNode(n.parent)) bad.push(`${f}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} uses ${n.text}`);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { files: [...seen], bad };
}
