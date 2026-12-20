// 公開の検証の置き場を作る（使い方は docs/ops/ci.md。check.sh が呼ぶ）: node .github/ci/prepare.mjs <center|server|contracts|screens> <置き場>
//   1. HEAD の中身を置き場へ写す（元の作業 tree・lockfile は変えない。commit していない変更は入らない）
//   2. job に要る workspace を決める（workspace どうしの依存をたどる）
//   3. 2 の workspace だけを `bun install --frozen-lockfile` で入れ、protocol を build する
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** job → 入れる workspace の dir（これらが依存する workspace は下で足す）。 */
const JOBS = {
  center: ["center", "server"], // center の test は packages/server の src も読む（remotes・worker-ws）
  server: ["server"],
  contracts: ["protocol"], // agent の契約の package は contractPackages が足す
  screens: ["ui", "center-client", "web", "center"], // ui の test は center/src の normalize と protocol/src を読む
};
/** agent の契約の package（#21 で 1 つに集約した）。 */
const BRIDGE = "agent-bridge";
/** 集約前の 2 つの名前。並行の実装を残さない検査のため要る。名前を連結で作るのは、旧名を探す test/runtime/boundary.test.ts に、この file が掛からないようにするため。 */
const BEFORE_BRIDGE = ["agent-" + "runtime", "agent-" + "plugins"];
/** この script が作った置き場の印。中身は contracts の job が流す agent の package（1 行に 1 つ。check.sh が読む）。 */
const MARK = ".bantou-ci";

const [job, destArg] = process.argv.slice(2);
if (!Object.hasOwn(JOBS, job ?? "") || !destArg) {
  console.error("usage: node .github/ci/prepare.mjs <center|server|contracts|screens> <置き場>");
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

/** agent の契約の package は packages/agent-bridge だけ。無ければ失敗、旧い 2 つの dir が在っても失敗。 */
function contractPackages() {
  const has = (dir) => existsSync(join(dest, "packages", dir));
  const old = BEFORE_BRIDGE.filter(has);
  if (old.length > 0) throw new Error(`旧い package（${old.join("・")}）が残っている。消す（#21）`);
  if (!has(BRIDGE)) throw new Error(`agent の契約の package（packages/${BRIDGE}）が無い`);
  return [BRIDGE];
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

// 3. 導入と protocol の build
run("bun", ["install", "--frozen-lockfile", ...[...need.values()].flatMap((n) => ["--filter", n])]);

// 非公開の SDK（@jai-tools）が依存に戻った時に落とす。公開の runner では上の導入が 401 で落ち、読める token や cache の在る手元ではここで落ちる
const store = join(dest, "node_modules/.bun");
const leaked = [...(existsSync(store) ? readdirSync(store) : []), ...(existsSync(join(dest, "node_modules")) ? readdirSync(join(dest, "node_modules")) : [])].filter((n) => n.startsWith("@jai-tools"));
if (leaked.length > 0) throw new Error("公開の検証の置き場に非公開の SDK が入った");

run("npm", ["run", "build"], join(dest, "packages/protocol"));
