/**
 * JAI の SDK を配布物へ入れる build の部品。SDK は scripts/jai-sdk.mjs が置いた物（repo root の .jai-sdk/<版>/）、無ければ node_modules の package。
 *   SDK が在る: ts は `bun build --define` で binary に入れ（jaiBuildDefine）、native addon と版は binary の外へ写す（stageJaiAddon）。対象の addon が無ければ build を失敗させる。
 *   SDK が無い: JAI の入らない binary を作る（JAI だけが理由つきで使えない）。前の build が残した addon は消す。
 *   env BANTOU_REQUIRE_JAI_SDK=1 の時は、SDK が無ければ build を失敗させる（release.sh が付ける。JAI の抜けた app を黙って出さない）。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { JAI_SDK_VERSION_FILE, jaiAddonName, jaiSdkDir } from "../src/agents/jai/sdk.js";

export const JAI_REQUIRE_ENV = "BANTOU_REQUIRE_JAI_SDK";
/** addon の無い build で、写す先の dir に置く印（tauri の resources は空でない dir を要る為）。 */
export const JAI_ABSENT_FILE = "jai-sdk.absent";

export type JaiArtifact = { path: string; name: string; version: string; entry: string };

/** SDK の addon・版・ts の入口。SDK が無ければ null（BANTOU_REQUIRE_JAI_SDK=1 なら投げる）。 */
export function jaiBuildArtifact(target?: string, root: string | null = jaiSdkDir(), env: NodeJS.ProcessEnv = process.env): JaiArtifact | null {
  const name = jaiTargetAddonName(target);
  if (root === null) {
    if (env[JAI_REQUIRE_ENV] === "1") throw new Error(`JAI SDK is missing (${JAI_REQUIRE_ENV}=1). Run: node scripts/jai-sdk.mjs`);
    console.warn("JAI SDK is missing; building without JAI (node scripts/jai-sdk.mjs places it)");
    return null;
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error("JAI SDK package has no valid version");
  }
  const path = join(root, "native", name);
  if (!existsSync(path)) throw new Error(`JAI SDK addon for build target is missing: ${path}`);
  return { path, name, version: pkg.version, entry: join(root, "dist", "index.js") };
}

export function jaiTargetAddonName(target?: string): string {
  if (!target) return jaiAddonName();
  const match = /^bun-(darwin|linux|windows)-(arm64|x64)(?:-baseline|-modern)?$/.exec(target);
  if (!match) throw new Error(`Unsupported JAI addon build target: ${target}`);
  return jaiAddonName(match[1] === "windows" ? "win32" : match[1], match[2]);
}

/** `bun build` に足す引数。sdk.ts の import(BANTOU_JAI_SDK_ENTRY) を SDK の入口に置き換える（path は sdk.ts から見た相対。作った Mac の path を binary に残さない）。 */
export function jaiBuildDefine(artifact: JaiArtifact | null): string[] {
  if (!artifact) return [];
  const from = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "agents", "jai");
  const rel = relative(from, artifact.entry).split(sep).join("/");
  return ["--define", `BANTOU_JAI_SDK_ENTRY=${JSON.stringify(rel)}`];
}

/** addon と版を写す。artifact が null の時は、その対象の addon を消す（mark = addon が 1 つも無い dir に印を置く）。 */
export function stageJaiAddon(outDir: string, artifact: JaiArtifact | null, options: { target?: string; mark?: boolean } = {}): void {
  mkdirSync(outDir, { recursive: true });
  if (!artifact) {
    rmSync(join(outDir, jaiTargetAddonName(options.target)), { force: true });
    if (options.mark && !readdirSync(outDir).some((f) => f.endsWith(".node"))) {
      rmSync(join(outDir, JAI_SDK_VERSION_FILE), { force: true });
      writeFileSync(join(outDir, JAI_ABSENT_FILE), "This build has no JAI SDK.\n", "utf8");
    }
    return;
  }
  rmSync(join(outDir, JAI_ABSENT_FILE), { force: true });
  copyFileSync(artifact.path, join(outDir, artifact.name));
  writeFileSync(join(outDir, JAI_SDK_VERSION_FILE), `${artifact.version}\n`, "utf8");
  console.log(`JAI SDK ${artifact.version} staged: ${join(outDir, artifact.name)}`);
}
