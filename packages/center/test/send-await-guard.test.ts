// 再発を防ぐ検査: Promise<boolean> を返す呼び出し（会話の send など）を、await せずに真偽として使っていないか。
// 三項・if・||・&&・! は Promise を真として扱うので、型の検査では見つからない。型検査器で全部の式を調べる。
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("Promise<boolean> を await せずに真偽として使っていない（src 全体）", () => {
  const cfgPath = resolve(root, "tsconfig.json");
  const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
  const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true });
  const checker = program.getTypeChecker();
  const isBoolPromise = (n: ts.Expression): boolean => {
    const t = checker.getTypeAtLocation(n);
    if (t.symbol?.name !== "Promise") return false;
    const args = checker.getTypeArguments(t as ts.TypeReference);
    return args.length === 1 && (args[0]!.flags & ts.TypeFlags.BooleanLike) !== 0;
  };
  const unwrap = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n);
  const bad: string[] = [];
  const report = (n: ts.Node, what: string) => {
    const sf = n.getSourceFile();
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart());
    bad.push(`${sf.fileName.replace(root + "/", "")}:${line + 1} ${what}`);
  };
  const check = (e: ts.Expression, what: string) => {
    const u = unwrap(e);
    if (isBoolPromise(u)) report(u, what);
  };
  const visit = (n: ts.Node) => {
    if (ts.isIfStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) check(n.expression, "条件に Promise");
    else if (ts.isConditionalExpression(n)) check(n.condition, "三項の条件に Promise");
    else if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) check(n.operand, "! に Promise");
    else if (ts.isBinaryExpression(n) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(n.operatorToken.kind)) {
      check(n.left, "|| / && の左に Promise");
    }
    ts.forEachChild(n, visit);
  };
  for (const sf of program.getSourceFiles()) if (!sf.isDeclarationFile && sf.fileName.startsWith(resolve(root, "src"))) visit(sf);
  assert.deepEqual(bad, []);
});

test("検査自体が効く: await 忘れの三項を見つける", () => {
  const src = "declare const send: () => Promise<boolean>;\nexport const x = send() ? 1 : 2;\n";
  const host = ts.createCompilerHost({});
  const orig = host.getSourceFile.bind(host);
  host.getSourceFile = (f, l, ...r) => (f === "/virt.ts" ? ts.createSourceFile(f, src, l, true) : orig(f, l, ...r));
  host.fileExists = (f) => f === "/virt.ts" || ts.sys.fileExists(f);
  const program = ts.createProgram(["/virt.ts"], { noEmit: true, strict: true, lib: ["lib.es2022.d.ts"], types: [] }, host);
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile("/virt.ts")!;
  let found = false;
  const visit = (n: ts.Node) => {
    if (ts.isConditionalExpression(n) && checker.getTypeAtLocation(n.condition).symbol?.name === "Promise") found = true;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.equal(found, true);
});
