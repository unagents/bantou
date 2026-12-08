#!/usr/bin/env node
// 偽の `codex queue`（test の道具）。動きは CODEX_HOME/mode の 1 語で決める。
// in = 入れて exit 0 / slow-in = 入れて、遅れて戻る / slow-out = 入れずに遅れて戻る / signal = 入れずに signal で終わる
// exit1 = 入れずに exit 1 / exit1-in = 入れて exit 1
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const home = process.env.CODEX_HOME ?? "";
const argv = process.argv.slice(2);
const text = argv[argv.indexOf("--message") + 1];
const mode = readFileSync(join(home, "mode"), "utf8").trim();
const enter = () => appendFileSync(join(home, "entered.log"), `${JSON.stringify(text)}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if (mode === "in") { enter(); process.exit(0); }
if (mode === "slow-in") { enter(); await wait(5000); process.exit(0); }
if (mode === "slow-out") { await wait(5000); process.exit(0); }
if (mode === "signal") process.kill(process.pid, "SIGKILL");
if (mode === "exit1") process.exit(1);
if (mode === "exit1-in") { enter(); process.exit(1); }
process.exit(2);
