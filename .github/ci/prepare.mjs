// 公開の検証の置き場を作る（使い方は docs/ops/ci.md。check.sh が呼ぶ）: node .github/ci/prepare.mjs <center|server|contracts> <置き場>
//   1. HEAD の中身を置き場へ写す（元の作業 tree・lockfile は変えない。commit していない変更は入らない）
//   2. job に要る workspace を決める（workspace どうしの依存をたどる）
//   3. center の job で、center が非公開の SDK を依存に持つ間だけ、写しの package.json と bun.lock からその 1 件を外し、型の境界を合成の型で埋める
//   4. 2 の workspace だけを `bun install --frozen-lockfile` で入れ、protocol を build する
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SDK = "@jai-tools/agent-sdk";
/** job → 入れる workspace の dir（これらが依存する workspace は下で足す）。 */
const JOBS = {
  center: ["center", "server"], // center の test は packages/server の src も読む（remotes・worker-ws）
  server: ["server"],
  contracts: ["protocol"], // agent の契約の package は contractPackages が足す
};
/** agent の契約の package。#21 で旧い 2 つを新しい 1 つに集約する。 */
const BRIDGE = "agent-bridge";
const BEFORE_BRIDGE = ["agent-runtime", "agent-plugins"];
/** この script が作った置き場の印。中身は contracts の job が流す agent の package（1 行に 1 つ。check.sh が読む）。 */
const MARK = ".bantou-ci";

const [job, destArg] = process.argv.slice(2);
if (!Object.hasOwn(JOBS, job ?? "") || !destArg) {
  console.error("usage: node .github/ci/prepare.mjs <center|server|contracts> <置き場>");
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const dest = resolve(destArg);
const run = (cmd, args, cwd = dest) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

// 1. 写し
if (existsSync(dest) && readdirSync(dest).length > 0 && !existsSync(join(dest, MARK))) {
  console.error(`置き場が空でなく、この script が作った物でもない: ${dest}`);
  process.exit(2);
}
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, MARK), "");
const tar = execFileSync("git", ["archive", "--format=tar", "HEAD"], { cwd: repo, maxBuffer: 1024 ** 3 });
execFileSync("tar", ["-xf", "-"], { cwd: dest, input: tar });

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const pkgPath = (dir) => join(dest, "packages", dir, "package.json");

/** 今の agent の契約の package。集約の前か後のどちらかの形だけを通す（無い・欠けている・新旧が並ぶのは失敗）。 */
function contractPackages() {
  const has = (dir) => existsSync(join(dest, "packages", dir));
  const old = BEFORE_BRIDGE.filter(has);
  if (has(BRIDGE) && old.length > 0) throw new Error(`packages/${BRIDGE} と旧い package（${old.join("・")}）が並んでいる。旧い方を消す（#21）`);
  if (has(BRIDGE)) return [BRIDGE];
  if (old.length === BEFORE_BRIDGE.length) return old;
  throw new Error(`agent の契約の package が無い（packages/${BRIDGE}、または packages/${BEFORE_BRIDGE.join(" と packages/")} の両方が要る）`);
}

// 2. 要る workspace（workspace どうしの依存をたどる）
const byName = new Map(readdirSync(join(dest, "packages")).filter((d) => existsSync(pkgPath(d))).map((d) => [readJson(pkgPath(d)).name, d]));
const need = new Map();
const add = (dir) => {
  if (!existsSync(pkgPath(dir))) throw new Error(`packages/${dir}/package.json が無い`);
  const pkg = readJson(pkgPath(dir));
  if (need.has(dir)) return;
  need.set(dir, pkg.name);
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) if (byName.has(dep)) add(byName.get(dep));
};
const contracts = job === "contracts" ? contractPackages() : [];
writeFileSync(join(dest, MARK), contracts.map((d) => `${d}\n`).join(""));
for (const dir of [...JOBS[job], ...contracts, "protocol"]) add(dir);
console.log(`workspace: ${[...need.keys()].join(" ")}`);

// 3. 非公開の SDK の境界（center を入れる job だけ。ほかの job は元の lockfile のまま）
const centerPkg = readJson(pkgPath("center"));
if (!need.has("center")) console.log("SDK の境界: この job は center を入れない。lockfile をそのまま使う");
else if (centerPkg.dependencies?.[SDK]) {
  delete centerPkg.dependencies[SDK];
  writeFileSync(pkgPath("center"), `${JSON.stringify(centerPkg, null, 2)}\n`);
  // bun.lock は「依存の宣言」と「実体」の 2 行だけを外す。ほかの版と sha512 はそのまま（--frozen-lockfile が食い違いを断る）
  const lock = join(dest, "bun.lock");
  const lines = readFileSync(lock, "utf8").split("\n");
  const kept = lines.filter((l) => !l.trimStart().startsWith(`"${SDK}":`));
  if (lines.length - kept.length !== 2) throw new Error(`bun.lock の ${SDK} の行が 2 つでない（${lines.length - kept.length}）。prepare.mjs を見直す`);
  writeFileSync(lock, kept.join("\n"));
  writeFileSync(
    join(dest, "packages/center/tsconfig.public.json"),
    JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { paths: { [SDK]: ["../../.github/ci/jai-agent-sdk.d.ts"] } } }, null, 2),
  );
  console.log(`SDK の境界: 写しから ${SDK} を外した（型は合成。実 SDK の検証ではない）`);
} else console.log(`SDK の境界: center は ${SDK} を依存に持たない。lockfile をそのまま使う`);

// 4. 導入と protocol の build
run("bun", ["install", "--frozen-lockfile", ...[...need.values()].flatMap((n) => ["--filter", n])]);

const store = join(dest, "node_modules/.bun");
const leaked = [...(existsSync(store) ? readdirSync(store) : []), ...(existsSync(join(dest, "node_modules")) ? readdirSync(join(dest, "node_modules")) : [])].filter((n) => n.startsWith("@jai-tools"));
if (leaked.length > 0) throw new Error("公開の検証の置き場に非公開の SDK が入った");

run("npm", ["run", "build"], join(dest, "packages/protocol"));
