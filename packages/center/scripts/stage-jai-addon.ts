/** SDK の native addon と版を配布先へ写す。対象の addon が無ければ build を失敗させる。 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export function jaiBuildArtifact(target?: string): { path: string; name: string; version: string } {
  let platform: string = process.platform;
  let arch: string = process.arch;
  if (target) {
    const match = /^bun-(darwin|linux|windows)-(arm64|x64)(?:-baseline|-modern)?$/.exec(target);
    if (!match) throw new Error(`Unsupported JAI addon build target: ${target}`);
    platform = match[1] === "windows" ? "win32" : match[1];
    arch = match[2];
  }
  const entry = createRequire(import.meta.url).resolve("@jai-tools/agent-sdk");
  const root = dirname(dirname(entry));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error("JAI SDK package has no valid version");
  }
  const name = `jai-addon.${platform}-${arch}.node`;
  const path = join(root, "native", name);
  if (!existsSync(path)) throw new Error(`JAI SDK addon for build target is missing: ${path}`);
  return { path, name, version: pkg.version };
}

export function stageJaiAddon(outDir: string, artifact: ReturnType<typeof jaiBuildArtifact>): void {
  mkdirSync(outDir, { recursive: true });
  copyFileSync(artifact.path, join(outDir, artifact.name));
  writeFileSync(join(outDir, "jai-addon.version"), `${artifact.version}\n`, "utf8");
  console.log(`JAI SDK ${artifact.version} staged: ${join(outDir, artifact.name)}`);
}
