import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { jaiBuildArtifact, jaiBuildDefine, stageJaiAddon } from "../../center/scripts/stage-jai-addon.js";

// Compiles `packages/center` into a single binary, staging it as a Tauri sidecar.
// Tauri requires the `-<target-triple>` suffix (see tauri.conf.json `bundle.externalBin`),
// which it strips when bundling. Usage: bun scripts/build-sidecar.ts [--target <rust-triple>]
// Triple precedence: --target, else env TAURI_ENV_TARGET_TRIPLE (set by the tauri CLI), else `rustc -vV` host.

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(scriptDir, "..");
const packagesDir = join(desktopDir, "..");

const BUN_TARGETS: Record<string, string> = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
};

// The server (npm `bantou`) version that pairs with this build. The center compares the servers it finds
// against it and tells a different one to update itself. Embedded via `bun build --env=BANTOU_PAIR_*`
// (a compiled binary cannot read package.json). The protocol `bantou` version needs no embedding: the
// center bundles @agent-hand/bantou-protocol.
const pairServerVersion = (): string => versionOf("server");

// The version of the app this center ships in (the release tag). The center reports it as its own version and compares
// the latest release against it; the version of packages/center is another number and does not move with a release.
// Embedded the same way. Bump packages/desktop/package.json before this runs.
const appVersion = (): string => versionOf("desktop");

function versionOf(name: string): string {
  const pkg = JSON.parse(readFileSync(join(packagesDir, name, "package.json"), "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error(`packages/${name}/package.json has no valid version: ${String(pkg.version)}`);
  }
  return pkg.version;
}

function hostTargetTriple(): string {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const line = out.split("\n").find((l) => l.startsWith("host:"));
  if (!line) {
    throw new Error("could not determine host target triple from `rustc -vV`");
  }
  return line.slice("host:".length).trim();
}

function targetFromArgs(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target") return argv[i + 1];
    if (argv[i].startsWith("--target=")) return argv[i].slice("--target=".length);
  }
  return undefined;
}

// 0.1.102 removed bantou-pty-wrapper, but the update path of 0.1.101 and earlier requires
// Contents/MacOS/bantou-pty-wrapper in bantou-center.app. Build the stub (packages/legacy-wrapper-stub) and stage it.
// Keep it for as long as updates from 0.1.101 and earlier are accepted.
function buildLegacyWrapperStub(triple: string, binariesDir: string) {
  const crateDir = join(packagesDir, "legacy-wrapper-stub");
  const cross = triple !== hostTargetTriple();
  console.log(`Building bantou-pty-wrapper stub (${triple})...`);
  execFileSync("cargo", ["build", "--release", ...(cross ? ["--target", triple] : [])], { cwd: crateDir, stdio: "inherit" });
  const built = join(crateDir, "target", ...(cross ? [triple] : []), "release", "bantou-pty-wrapper");
  const dest = join(binariesDir, `bantou-pty-wrapper-${triple}`);
  copyFileSync(built, dest);
  chmodSync(dest, 0o755);
  console.log(`Sidecar staged: ${dest}`);
}

function main() {
  const triple = targetFromArgs(process.argv.slice(2)) || process.env.TAURI_ENV_TARGET_TRIPLE || hostTargetTriple();
  const bunTarget = BUN_TARGETS[triple];
  if (!bunTarget) {
    throw new Error(`unsupported target triple: ${triple} (supported: ${Object.keys(BUN_TARGETS).join(", ")})`);
  }

  // null when this host has no JAI SDK (the app is built without JAI; release.sh sets BANTOU_REQUIRE_JAI_SDK=1 to fail here instead).
  const addon = jaiBuildArtifact(bunTarget);
  const protocolDir = join(packagesDir, "protocol");
  console.log("Building packages/protocol...");
  execFileSync("npm", ["run", "build"], { cwd: protocolDir, stdio: "inherit" });

  const binariesDir = join(desktopDir, "src-tauri", "binaries");
  const dest = join(binariesDir, `bantou-center-${triple}`);
  mkdirSync(binariesDir, { recursive: true });

  const serverVersion = pairServerVersion();
  const version = appVersion();
  console.log(`Building bantou-center (${bunTarget}), app version ${version}, paired server version ${serverVersion}...`);
  execFileSync(
    "bun",
    [
      "build",
      "--compile",
      join(packagesDir, "center", "src", "cli.ts"),
      "--target",
      bunTarget,
      "--env=BANTOU_PAIR_*",
      ...jaiBuildDefine(addon),
      "--outfile",
      dest,
    ],
    { cwd: desktopDir, stdio: "inherit", env: { ...process.env, BANTOU_PAIR_SERVER_VERSION: serverVersion, BANTOU_PAIR_APP_VERSION: version } },
  );
  chmodSync(dest, 0o755);

  console.log(`Sidecar staged: ${dest}`);
  stageJaiAddon(join(binariesDir, "jai-sdk"), addon, { target: bunTarget, mark: true });

  buildLegacyWrapperStub(triple, binariesDir);
}

main();
