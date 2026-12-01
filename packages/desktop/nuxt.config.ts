// Nuxt 4 SPA served inside the Tauri webview.
// Tauri-specific settings follow https://tauri.app/start/frontend/nuxt/ ;
// `devServer.port` is 1420 so `src-tauri/tauri.conf.json > build.devUrl` can point at it.
// Only the E2E run moves it (`E2E_PORT`, see playwright.config.ts), so two work trees can run at once.
// Shared screen parts (modules, css, colorMode, fonts, components ...) come from the `../ui` layer.
export default defineNuxtConfig({
  extends: ["../ui"],
  compatibilityDate: "2025-05-15",
  srcDir: "src/",
  devtools: { enabled: false },
  // SPA: `nuxt generate` emits `.output/public/index.html` + client bundles (no SSR).
  ssr: false,
  devServer: {
    host: "0",
    port: Number(process.env.E2E_PORT) || 1420,
  },
  vite: {
    // Better support for Tauri CLI output
    clearScreen: false,
    // Enable environment variables
    envPrefix: ["VITE_", "TAURI_"],
    server: {
      // Tauri requires a consistent port
      strictPort: true,
    },
  },
  // Avoids error [unhandledRejection] EMFILE: too many open files, watch
  ignore: ["**/src-tauri/**"],
});
