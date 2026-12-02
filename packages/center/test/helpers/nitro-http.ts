import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { HttpOptions } from "../../src/http-context.js";
import { serveCenterHttp, type CenterHttp, type NodeListener } from "../../src/http-serve.js";

/**
 * 前の startHttpServer の代わり: Nitro の listener（nuxt build の .output/server/index.mjs）を、入口と同じ形（src/http-serve.ts）の
 * node:http の server に載せて起こす。口の中身は Nitro の middleware・route が答える。先に `npm run build`（nuxt build）が要る。
 */
const OUTPUT_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".output", "server", "index.mjs");

let listener: Promise<NodeListener> | undefined;

export function nitroListener(): Promise<NodeListener> {
  listener ??= (async () => {
    if (!existsSync(OUTPUT_ENTRY)) throw new Error(`Nitro の出力が無い（${OUTPUT_ENTRY}）。先に packages/center で npm run build を行う`);
    return ((await import(pathToFileURL(OUTPUT_ENTRY).href)) as { listener: NodeListener }).listener;
  })();
  return listener;
}

export async function startHttpServer(opts: HttpOptions): Promise<CenterHttp> {
  return serveCenterHttp(await nitroListener(), opts);
}
