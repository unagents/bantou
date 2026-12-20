#!/usr/bin/env node
// 旧版混在の A の確かめ用の偽の codex（本物へは問い合わせない）。呼ばれる度に引数を FAKE_CODEX_LOG へ 1 行足してから、server の test の偽の `codex app-server`（FAKE_CODEX_WORKER）へ渡す。
import { appendFileSync } from "node:fs";
if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(process.argv.slice(2)) + "\n");
await import(process.env.FAKE_CODEX_WORKER);
