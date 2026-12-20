// 旧版混在の test を手元で流す（npm run test:version-mix）。公開版の取得が要るので、公開の Actions の必須の job には入れない。
// 取得できない時は skip でなく失敗にする（流したつもりにならない）。置き場: ${VMIX_DIR:-<repo>/.vmix}（新=develop の写し・old=tag・fc=branch・npm-server=npm の bantou）。
// 前提: bun（無ければ npm の bun を VMIX_BUN で指す）・node 22・npm・git・network。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dir = resolve(process.env.VMIX_DIR ?? join(repo, ".vmix"));
const TAG = "v0.1.121", FC_BRANCH = "feat/remote-agent-center", NPM_VERSION = "0.13.0";
const sh = (cmd, args, cwd = repo, env = {}) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
const fail = (m) => { console.error(`失敗（skip にしない）: ${m}`); process.exit(1); };
const bun = process.env.VMIX_BUN ?? "bun";
try { execFileSync(bun, ["--version"], { stdio: "ignore" }); } catch { fail(`bun が無い（${bun}）。VMIX_BUN で指す`); }
mkdirSync(dir, { recursive: true });
const step = (what, f) => { try { f(); } catch (e) { fail(`${what}: ${e instanceof Error ? e.message : e}`); } };

// 1. 公開版の取得
step("git fetch（tag・branch）", () => sh("git", ["fetch", "origin", `refs/tags/${TAG}:refs/tags/${TAG}`, FC_BRANCH]));
const npmDir = join(dir, "npm-server");
step(`npm の bantou@${NPM_VERSION}`, () => { mkdirSync(npmDir, { recursive: true }); sh("npm", ["init", "-y"], npmDir); sh("npm", ["i", `bantou@${NPM_VERSION}`, "--no-audit", "--no-fund"], npmDir); });
if (!existsSync(join(npmDir, "node_modules/.bin/bantou"))) fail("npm の bantou が入っていない");
// 2. 旧 Center（tag）の checkout と protocol の build（SDK だけ入らない: 非公開の package。Center の remotes・server-link は使わない）
const old = join(dir, "wt-old");
if (!existsSync(old)) step("tag の checkout", () => sh("git", ["worktree", "add", "--detach", old, TAG]));
step("旧 Center の install", () => { try { sh(bun, ["install", "--frozen-lockfile", "--filter", "@agent-hand/bantou-center", "--filter", "bantou"], old); } catch { /* 非公開の SDK 1 つだけ入らない。下の build で足りなければ落ちる */ } sh("npm", ["run", "build"], join(old, "packages/protocol")); });
// 3. feat/remote-agent-center と今の develop（HEAD）の置き場（.github/ci/prepare.mjs）
const fc = join(dir, "wt-fc");
if (!existsSync(fc)) step("branch の checkout", () => sh("git", ["worktree", "add", "--detach", fc, `origin/${FC_BRANCH}`]));
step("fc の install", () => sh("node", [".github/ci/prepare.mjs", "center", join(dir, "fc")], fc, { PATH: `${dirname(bun)}:${process.env.PATH}` }));
step("今の版の install", () => sh("node", [".github/ci/prepare.mjs", "center", join(dir, "new")], repo, { PATH: `${dirname(resolve(bun))}:${process.env.PATH}` }));
// 4. 流す（process の時機を見るので 1 つずつ）。今の版の置き場へ test を写して流す
const newCenter = join(dir, "new/packages/center");
step("test の写し", () => sh("cp", ["-r", join(repo, "packages/center/test/version-mix"), join(newCenter, "test/")]));
sh("node", ["--import", "tsx", "--test", "--test-concurrency=1", "test/version-mix/mix.test.ts"], newCenter, { VMIX_OLD: old, VMIX_FC: join(dir, "fc"), VMIX_NPM: npmDir, VMIX_TMP: join(dir, "tmp") });
