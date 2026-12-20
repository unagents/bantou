// 旧版混在の test を手元で流す（npm run test:version-mix）。公開版の取得が要るので、公開の Actions の必須の job には入れない。
// 取得できない時は skip でなく失敗にする（流したつもりにならない）。置き場: ${VMIX_DIR:-<repo>/.vmix}（新=develop の写し・old=tag・npm-server=npm の bantou）。
// 前提: bun（無ければ npm の bun を VMIX_BUN で指す）・node 22・npm・git・network。
import { execFileSync, spawn } from "node:child_process";
import { sweepMarked } from "./sweep.mjs";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dir = resolve(process.env.VMIX_DIR ?? join(repo, ".vmix"));
// 公開版の固定。npm は版と integrity（取得した中身がこの値と違えば失敗）、tag は commit（tag が付け替えられても失敗）
const TAG = "v0.1.121", TAG_COMMIT = "a6fdcaf7362279a00d543a2c7c25337e0f63ce35", NPM_VERSION = "0.13.0";
const NPM_INTEGRITY = "sha512-BFjwLpDs0Nh7exY+gzs8GCJB+Duaui1gNlhCQyCRz5wxMhyjCeloUUIVWgEt3dY8qY4KNjvsF2jnH6xzMyP5wg==";
const FILES = ["mix.test.ts", "rollback.test.ts"];
const t0 = Date.now();
const sh = (cmd, args, cwd = repo, env = {}) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
const fail = (m) => { console.error(`失敗（skip にしない）: ${m}`); process.exit(1); };
const bun = process.env.VMIX_BUN ?? "bun";
try { execFileSync(bun, ["--version"], { stdio: "ignore" }); } catch { fail(`bun が無い（${bun}）。VMIX_BUN で指す`); }
mkdirSync(dir, { recursive: true });
const step = (what, f) => { try { f(); } catch (e) { fail(`${what}: ${e instanceof Error ? e.message : e}`); } };

// 1. 公開版の取得
step("git fetch（tag）", () => sh("git", ["fetch", "origin", `refs/tags/${TAG}:refs/tags/${TAG}`]));
const npmDir = join(dir, "npm-server");
step(`npm の bantou@${NPM_VERSION}`, () => { mkdirSync(npmDir, { recursive: true }); sh("npm", ["init", "-y"], npmDir); sh("npm", ["i", `bantou@${NPM_VERSION}`, "--no-audit", "--no-fund"], npmDir); });
if (!existsSync(join(npmDir, "node_modules/.bin/bantou"))) fail("npm の bantou が入っていない");
step("npm の bantou の integrity", () => { const got = JSON.parse(readFileSync(join(npmDir, "package-lock.json"), "utf8")).packages?.["node_modules/bantou"]; if (got?.version !== NPM_VERSION || got?.integrity !== NPM_INTEGRITY) throw new Error(`固定と違う: ${got?.version} ${got?.integrity}`); });
step("tag の commit", () => { const c = execFileSync("git", ["rev-parse", `${TAG}^{commit}`], { cwd: repo }).toString().trim(); if (c !== TAG_COMMIT) throw new Error(`${TAG} は ${c}（固定は ${TAG_COMMIT}）`); });
// 2. 旧 Center（tag）の checkout と protocol の build（SDK だけ入らない: 非公開の package。Center の remotes・server-link は使わない）
const old = join(dir, "wt-old");
if (!existsSync(old)) step("tag の checkout", () => sh("git", ["worktree", "add", "--detach", old, TAG]));
// 毎回確かめる: 使う checkout が固定の tag の commit で、作業の変更が無い（黙って作り直さない）
step("wt-old の確認", () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: old }).toString().trim();
  if (head !== TAG_COMMIT) throw new Error(`${old} の HEAD は ${head}（固定は ${TAG_COMMIT}）。直し方: git worktree remove --force ${old} して、もう一度流す`);
  const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: old }).toString().trim();
  if (dirty) throw new Error(`${old} に作業の変更がある:\n${dirty.slice(0, 500)}\n直し方: git worktree remove --force ${old} して、もう一度流す`);
});
step("npm の bantou の version", () => { const v = JSON.parse(readFileSync(join(npmDir, "node_modules/bantou/package.json"), "utf8")).version; if (v !== NPM_VERSION) throw new Error(`展開した bantou は ${v}（固定は ${NPM_VERSION}）。直し方: ${npmDir} を消して、もう一度流す`); });
step("旧 Center の install", () => { try { sh(bun, ["install", "--frozen-lockfile", "--filter", "@agent-hand/bantou-center", "--filter", "bantou"], old); } catch { /* 非公開の SDK 1 つだけ入らない。下の build で足りなければ落ちる */ } sh("npm", ["run", "build"], join(old, "packages/protocol")); });
// 3. 今の develop（HEAD）の置き場（.github/ci/prepare.mjs）
step("今の版の install", () => sh("node", [".github/ci/prepare.mjs", "center", join(dir, "new")], repo, { PATH: `${dirname(resolve(bun))}:${process.env.PATH}` }));
// 4. 流す（process の時機を見るので 1 つずつ）。今の版の置き場へ test を写して流す
const newCenter = join(dir, "new/packages/center");
step("test の写し", () => { rmSync(join(newCenter, "test/version-mix"), { recursive: true, force: true }); cpSync(join(repo, "packages/center/test/version-mix"), join(newCenter, "test/version-mix"), { recursive: true }); mkdirSync(join(dir, "new/scripts/version-mix"), { recursive: true }); cpSync(join(repo, "scripts/version-mix/sweep.mjs"), join(dir, "new/scripts/version-mix/sweep.mjs")); });
const t1 = Date.now();
if (process.env.VMIX_PREP_ONLY) { console.log("準備だけ（VMIX_PREP_ONLY）"); process.exit(0); }
console.log(`取得と install: ${Math.round((t1 - t0) / 1000)} 秒`);
// 後始末: 落ちた時・Ctrl-C・SIGTERM の時に、台が起こした物（置き場 <dir>/tmp/rig- を印に持つ Server・偽の CLI。別の process group の物も）だけを番号で止める
const marker = join(dir, "tmp", "rig-");
const sweep = () => { const p = sweepMarked(marker); if (p.length) console.error(`台が起こした process を止めた: ${p.join(" ")}`); };
const child = spawn("node", ["--import", "tsx", "--test", "--test-concurrency=1", ...FILES.map((f) => `test/version-mix/${f}`)], { cwd: newCenter, stdio: "inherit", env: { ...process.env, VMIX_OLD: old, VMIX_NPM: npmDir, VMIX_TMP: join(dir, "tmp") } });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { child.kill(sig); setTimeout(() => { sweep(); process.exit(sig === "SIGINT" ? 130 : 143); }, 1500); });
child.on("exit", (code, sig) => { sweep(); console.log(`test: ${Math.round((Date.now() - t1) / 1000)} 秒`); process.exit(code ?? (sig ? 1 : 0)); });
