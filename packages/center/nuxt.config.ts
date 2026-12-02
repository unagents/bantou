import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineNuxtConfig } from "nuxt/config";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "src");

// UI は持たない。Nitro だけを使う headless の center（bantou-server と同じ形）。
// listen しない（node-listener）。入口（src/cli.ts）が node:http の server を持ち、daemon の時だけ .output の listener を載せる
export default defineNuxtConfig({
  compatibilityDate: "2026-10-28",
  ssr: false,
  pages: false,
  devtools: { enabled: false },
  telemetry: false,
  typescript: { typeCheck: false, strict: true },
  nitro: {
    preset: "node-listener",
    // 静的 file は配らない（center の口は route だけ。知らない path は middleware が {"error":"not found"} の 404 を返す）
    serveStatic: false,
    rollupConfig: {
      plugins: [
        {
          // src/ は NodeNext の書き方（`./foo.js` で foo.ts を指す）。Nitro の rollup は .js を .ts に読み替えないので、ここで読み替える
          name: "bantou-center-src-js-to-ts",
          resolveId(source: string, importer: string | undefined) {
            if (!importer || !source.startsWith(".") || !source.endsWith(".js")) return null;
            const ts = resolve(dirname(importer), `${source.slice(0, -3)}.ts`);
            return ts.startsWith(srcDir) && existsSync(ts) ? ts : null;
          },
        },
      ],
    },
  },
});
