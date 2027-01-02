// bantou-center の npm 起動ラッパーの本体（#273）。設計: docs/design/center-npx-systemd.md 3.3
// する事: host の platform / arch に合う arch 別 package の binary を探し、sha256 を照合して、引数・環境（npm_config_call と npm_config_package は除く）・stdio をそのまま渡して起こす。
// しない事: network からの取得、別 path や環境変数での binary の差し替え。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 起動条件の誤り。center の終了コードと同じ番号（unit は起こし直さない）。 */
export const EXIT_CONFIG = 78;
/** 対応する platform-arch と、その binary を持つ package。ここに無い組は起こさない。 */
export const TARGETS = Object.freeze({
  "linux-x64": "bantou-center-linux-x64",
  "linux-arm64": "bantou-center-linux-arm64",
});
/** 子へそのまま渡す signal（center が後始末に使う 3 つ）。 */
export const FORWARDED_SIGNALS = Object.freeze(["SIGTERM", "SIGINT", "SIGHUP"]);

/**
 * 子へ渡す環境。npx は自分の `-c` と `--package` を npm_config_call / npm_config_package として子へ渡す。
 * 残すと center が起こす全ての npx（MCP server など）が失敗するので、この 2 つだけを外す（#287）。元の env は変えない。
 */
export function childEnv(env) {
  const out = { ...env };
  delete out.npm_config_call;
  delete out.npm_config_package;
  return out;
}

export function targetPackage(platform, arch) {
  return TARGETS[`${platform}-${arch}`] ?? null;
}

/** arch 別 package の package.json を読み、binary の path と metadata を返す。形が違えば投げる。 */
export function locate(pkgName, resolve) {
  const pkgJson = resolve(`${pkgName}/package.json`);
  const pkg = JSON.parse(readFileSync(pkgJson, "utf8"));
  const meta = pkg.bantouCenter;
  if (pkg.name !== pkgName) throw new Error(`package name is ${JSON.stringify(pkg.name)}`);
  if (!meta || typeof meta.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(meta.sha256)) throw new Error("bantouCenter.sha256 is missing");
  return { binary: join(dirname(pkgJson), "bin", "bantou-center"), sha256: meta.sha256, version: pkg.version };
}

export function sha256File(path) {
  return new Promise((ok, ng) => {
    const h = createHash("sha256");
    createReadStream(path).on("error", ng).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex")));
  });
}

function ownVersion() {
  const here = dirname(fileURLToPath(import.meta.url));
  return JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")).version;
}

function runChild(binary, argv, env, proc, spawnFn, err) {
  return new Promise((done) => {
    const child = spawnFn(binary, argv, { stdio: "inherit", env });
    const handlers = FORWARDED_SIGNALS.map((s) => {
      const h = () => {
        try {
          child.kill(s);
        } catch {
          // 子が既に居ない時は何もしない（exit の通知で終わる）
        }
      };
      proc.on(s, h);
      return [s, h];
    });
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      for (const [s, h] of handlers) proc.off(s, h);
      done(code);
    };
    child.once("error", (e) => {
      err(`cannot start ${binary}: ${e.message}`);
      finish(EXIT_CONFIG);
    });
    // 子が signal で死んだ時は 128 + 番号（shell と同じ表し方）
    child.once("exit", (code, signal) => finish(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}

/**
 * ラッパーの入口。終了コードを返す（process.exit は呼ばない）。引数の差し替えは test 用。
 * @param {{platform?:string, arch?:string, argv?:string[], env?:Record<string,string|undefined>, resolve?:(id:string)=>string, stderr?:{write:(s:string)=>unknown}, proc?:NodeJS.Process, spawnFn?:typeof spawn, selfVersion?:string}} [o]
 */
export async function main(o = {}) {
  const platform = o.platform ?? process.platform;
  const arch = o.arch ?? process.arch;
  const argv = o.argv ?? process.argv.slice(2);
  const stderr = o.stderr ?? process.stderr;
  const proc = o.proc ?? process;
  const resolve = o.resolve ?? createRequire(import.meta.url).resolve;
  const err = (m) => stderr.write(`bantou-center (npm launcher): ${m}\n`);

  const name = targetPackage(platform, arch);
  if (!name) {
    err(`unsupported platform ${platform}/${arch}. supported: ${Object.keys(TARGETS).map((k) => k.replace("-", "/")).join(", ")}`);
    return EXIT_CONFIG;
  }
  let found;
  let selfVersion;
  try {
    selfVersion = o.selfVersion ?? ownVersion();
    found = locate(name, resolve);
  } catch (e) {
    err(`binary package ${name} is not installed or is broken: ${e.message}`);
    return EXIT_CONFIG;
  }
  if (found.version !== selfVersion) {
    err(`version mismatch: launcher ${selfVersion}, ${name} ${found.version}`);
    return EXIT_CONFIG;
  }
  // latest の unit は、起動の前に確定した版をここへ渡す。違う版が入っていたら起こさない
  const expected = (o.env ?? process.env).BANTOU_CENTER_EXPECT_VERSION;
  if (expected !== undefined && expected !== selfVersion) {
    err(`version mismatch: expected ${JSON.stringify(expected)}, launcher ${selfVersion}`);
    return EXIT_CONFIG;
  }
  let actual;
  try {
    actual = await sha256File(found.binary);
  } catch (e) {
    err(`cannot read ${found.binary}: ${e.message}`);
    return EXIT_CONFIG;
  }
  if (actual !== found.sha256) {
    err(`sha256 mismatch for ${found.binary}: expected ${found.sha256}, got ${actual}`);
    return EXIT_CONFIG;
  }
  return runChild(found.binary, argv, childEnv(o.env ?? process.env), proc, o.spawnFn ?? spawn, err);
}
