/**
 * 置いてある JAI の SDK（scripts/jai/sdk.mjs）が、この center で使えるかを見る。SDK の版を上げる時と、SDK を置いた後に流す。モデルへは問い合わせない。
 * 見る物: (1) 型 = SDK の宣言と、bridge の自前の型（src/plugins/jai/sdk-types.ts）のずれ、(2) SDK の import と addon の読み込み（この node で）、(3) model-catalog.json の形。
 * SDK の中身（宣言・catalog の値）は出さない。出すのは件数と、ずれの出た所の診断の番号だけ。
 * 流し方: packages/center で `node --import tsx scripts/jai-sdk-check.ts`（center の薄い入口が host を渡して runJaiSdkCheck を呼ぶ）。終了コード: 0 = 全部 OK、1 = どれかが NG、2 = SDK が無い。
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** center が渡す物。bridge は center を import しない。 */
export type JaiCheckHost = {
  sdkDir: () => string | null;
  loadSdk: () => Promise<{ query?: unknown }>;
  findAddon: () => { ok: true; path: string; version: string; source: string } | { ok: false; reason: string };
  /** 自前の型（src/plugins/jai/sdk-types.ts）の絶対 path */
  ownTypesFile: string;
};

/** 実在しない file を 1 つ足して型を見る。SDK だけが持つ event は、実行時に読み飛ばす（event-shape.ts）ので、種類の同じ物だけを比べる。 */
function typeErrors(sdkDir: string, ownTypesFile: string): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = join(here, "jai-sdk-types.virtual.ts");
  const checks: [string, string][] = [
    ["query() に渡す物", "export const q: (input: Parameters<Own.JaiSdkModule['query']>[0]) => unknown = real.query;"],
    ["動いている会話の口", "export const c: Pick<Own.JaiQuery, 'interrupt' | 'setModel' | 'close'> = started;"],
    ["event", "export const e: Own.JaiEvent = event;"],
    ["event の種類", "export const t: RealEvent['type'] = ownType;"],
  ];
  const head = [
    `import type * as Own from ${JSON.stringify(ownTypesFile.replace(/\.ts$/, ".js"))};`,
    `type Real = typeof import(${JSON.stringify(join(sdkDir, "dist", "index.js"))});`,
    `type Started = ReturnType<Real["query"]>;`,
    `type RealEvent = Started extends AsyncIterable<infer E> ? E : never;`,
    `declare const real: Real; declare const started: Started; declare const ownType: Own.JaiEvent["type"];`,
    `declare const event: Extract<RealEvent, { type: Own.JaiEvent["type"] }>;`,
  ];
  const source = [...head, ...checks.map(([, line]) => line)].join("\n");
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, noEmit: true, skipLibCheck: true, types: ["node"] };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (f) => f === file || fileExists(f);
  host.readFile = (f) => (f === file ? source : readFile(f));
  host.getSourceFile = (f, v, ...rest) => (f === file ? ts.createSourceFile(f, source, v) : getSourceFile(f, v, ...rest));
  const program = ts.createProgram([file], options, host);
  const sf = program.getSourceFile(file);
  return ts.getPreEmitDiagnostics(program, sf).map((d) => {
    const line = sf && d.start !== undefined ? sf.getLineAndCharacterOfPosition(d.start).line : -1;
    return `${checks[line - head.length]?.[0] ?? "宣言の読み込み"}（TS${d.code}）`;
  });
}


export async function runJaiSdkCheck(host: JaiCheckHost): Promise<number> {
const dir = host.sdkDir();
if (dir === null) {
  console.error("jai-sdk-check: SDK が無い（repo root で node packages/agent-bridge/scripts/jai/sdk.mjs）");
  return 2;
}
let bad = 0;
const report = (what: string, ok: boolean, detail: string) => {
  if (!ok) bad++;
  console.log(`jai-sdk-check: ${ok ? "ok" : "NG"} ${what}: ${detail}`);
};
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";

const errors = typeErrors(dir, host.ownTypesFile);
report("型", errors.length === 0, errors.length === 0 ? "ずれ無し" : `ずれ ${errors.length} 件: ${errors.join("、")}`);

try {
  const sdk = await host.loadSdk();
  report("SDK の import", typeof sdk.query === "function", `node ${process.versions.node}`);
} catch (e) {
  report("SDK の import", false, message(e));
}

const addon = host.findAddon();
try {
  if (!addon.ok) throw new Error(addon.reason);
  const loaded = createRequire(import.meta.url)(addon.path) as object;
  report("addon", Object.keys(loaded).length > 0, `版 ${addon.version}、出どころ ${addon.source}、口 ${Object.keys(loaded).length} 件`);
} catch (e) {
  report("addon", false, message(e));
}

try {
  const c = JSON.parse(readFileSync(join(dir, "model-catalog.json"), "utf8")) as { schemaVersion?: unknown; models?: unknown; recommendedModelId?: unknown };
  const models = Array.isArray(c.models) ? (c.models as Record<string, unknown>[]) : [];
  const shaped = models.length > 0 && models.every((m) => ["id", "label", "value"].every((k) => typeof m?.[k] === "string" && m[k] !== ""));
  const unique = new Set(models.map((m) => m.id)).size === models.length;
  const known = models.some((m) => m.id === c.recommendedModelId);
  report("model-catalog.json", typeof c.schemaVersion === "number" && shaped && unique && known, `schemaVersion ${typeof c.schemaVersion}、models ${models.length} 件（id・label・value の文字列: ${shaped}、id の重なり無し: ${unique}）、recommendedModelId が models に在る: ${known}`);
} catch (e) {
  report("model-catalog.json", false, message(e));
}
return bad === 0 ? 0 : 1;
}
