#!/usr/bin/env node
// 旧版混在の test 用の偽の codex（本物へは問い合わせない）。呼ばれた CLI の名前・引数・時刻を FAKE_LOG に足し、FAKE_GATE の file ができるまで待ってから、server の test の偽の `codex app-server`（FAKE_CODEX_WORKER）へ渡す。
import "./guard.mjs";
import { appendFileSync, existsSync } from "node:fs";
appendFileSync(process.env.FAKE_LOG, `${Date.now()} codex ${JSON.stringify(process.argv.slice(2).slice(1)).slice(0, 160)}\n`);
while (!existsSync(process.env.FAKE_GATE)) await new Promise((r) => setTimeout(r, 100));
await import(process.env.FAKE_CODEX_WORKER);
