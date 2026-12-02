import { fileURLToPath } from "node:url";
import { defineNuxtConfig } from "nuxt/config";

// UI は持たない。Nitro だけを使う headless サーバー
export default defineNuxtConfig({
  compatibilityDate: "2026-10-28",
  ssr: false,
  pages: false,
  devtools: { enabled: false },
  telemetry: false,
  // agent-messenger の client（1 server = 1 peer）。名前と summary は runtimeConfig.messenger.name / summary を
  // NUXT_MESSENGER_NAME / NUXT_MESSENGER_SUMMARY（bin wrapper が bin/serve.mjs で決めて設定）で上書きする。
  // broker は立てさせない（内蔵 broker は bin が Nitro の前に立てる。bin/broker.mjs）。broker の解決は client の通常の解決のまま
  modules: ["@unagents/messenger-nuxt"],
  messenger: { autoStartBroker: false },
  // listen しない（port は内蔵 broker だけが持つ）。bin wrapper が import して起動する。
  // 内蔵 broker は bundle から import しない（bin が立てる）ので、.output/server/node_modules に置く様に trace に足す
  nitro: { preset: "node-listener", externals: { traceInclude: [fileURLToPath(import.meta.resolve("@unagents/messenger-broker"))] } },
  typescript: { typeCheck: false, strict: true },
  runtimeConfig: {
    bantou: {
      // NUXT_BANTOU_CONFIG_PATH（bin wrapper が設定）で上書きされる
      configPath: "",
      // NUXT_BANTOU_PROTOCOL_DIR（bin wrapper が設定）で上書きされる。bantou protocol 定義（protocol.json）の dir
      protocolDir: "",
      // NUXT_BANTOU_SERVER_VERSION（bin wrapper が設定）で上書きされる。この server の npm 版（package.json の version）
      serverVersion: "",
    },
  },
});
