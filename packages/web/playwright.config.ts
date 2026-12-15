import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";

// The web app's e2e: the built backend behind the guard, a fake center, a phone-sized chromium. `bun run e2e` builds first.
// CHROMIUM_PATH: a chromium (headless shell) executable to use instead of the one Playwright would look for.
const executablePath = process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH) ? process.env.CHROMIUM_PATH : undefined;
// E2E_WEBKIT=1: also the WebKit (Safari engine) projects, phone (iPhone) and PC (Desktop Safari) width, picking the specs
// the way the chromium ones do. Off by default: the Linux hosts that run the e2e have no WebKit; a Mac runs them with
// `playwright install webkit` once and e.g. `E2E_WEBKIT=1 playwright test --project=webkit-phone --project=webkit-pc`.
const webkit = process.env.E2E_WEBKIT === "1";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 1,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  projects: [
    { name: "phone", testIgnore: "**/pc-*.spec.ts", use: { ...devices["Pixel 7"], launchOptions: { executablePath } } },
    // PC width (1024px and up): the desktop's 2 columns.
    { name: "pc", testMatch: "**/pc-*.spec.ts", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, launchOptions: { executablePath } } },
    ...(webkit
      ? [
          { name: "webkit-phone", testIgnore: "**/pc-*.spec.ts", use: { ...devices["iPhone 15"] } },
          { name: "webkit-pc", testMatch: "**/pc-*.spec.ts", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 800 } } },
        ]
      : []),
  ],
});
