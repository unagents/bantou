#!/usr/bin/env node
// bantou-center の npm 入口（#273）。本体は ../lib/launch.mjs。引数は全部そのまま center の binary へ渡す。
import { main } from "../lib/launch.mjs";

process.exit(await main());
