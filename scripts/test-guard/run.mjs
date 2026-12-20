// 番人つきで 1 つの命令を流す（npm の script から呼ぶ）: node <相対>/scripts/test-guard/run.mjs <命令> [引数...]
// 子の環境だけを替える（PATH・HOME・SHELL）。この process と利用者の環境は変えない。終わりに番人の一時 dir を消し、子の終了 code で終わる。
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { guardedEnv } from "./cli-guard.mjs";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error("usage: run.mjs <命令> [引数...]"); process.exit(2); }
const { root, env } = guardedEnv();
const child = spawn(cmd, args, { stdio: "inherit", env });
const fwd = (sig) => () => child.kill(sig);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, fwd(s));
child.on("error", (e) => { console.error(`run.mjs: ${cmd} を起こせない: ${e.message}`); rmSync(root, { recursive: true, force: true }); process.exit(127); });
child.on("close", (code, sig) => { rmSync(root, { recursive: true, force: true }); process.exit(code ?? (sig ? 128 + (osConstants.signals[sig] ?? 0) : 1)); });
