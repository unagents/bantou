import { defineConfig, devices } from "@playwright/test";

import type { Seed } from "./e2e/mock/bantou";
import { OUTPUT_DIR } from "./e2e/paths";
import { defaultSeed } from "./e2e/seed";

/**
 * E2E against the Nuxt dev server with the Tauri IPC mocked in the browser
 * (careery pattern). No Rust build, no broker, no claude process.
 *
 * Browser: Playwright's own chromium (`playwright install chromium`, run by
 * the `pree2e` script). `E2E_CHANNEL=chrome` switches to the system Chrome.
 *
 * Env: E2E_PORT (1420), E2E_CHANNEL (unset = Playwright's chromium),
 * E2E_TIMEOUT (60000 ms), E2E_RETRIES (0), E2E_MAX_FAILURES (5),
 * E2E_WORKERS (1).
 */
const num = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  return n;
};

const port = num("E2E_PORT", 1420);
const channel = process.env.E2E_CHANNEL || undefined;

export default defineConfig<{ seed: Seed }>({
  testDir: "./e2e",
  outputDir: OUTPUT_DIR,
  globalSetup: "./e2e/global-setup.ts",
  // Fail fast: a stuck test ends after a minute, a failure is reported as a
  // failure (no retry hides it), and a broken run stops after a few failures.
  timeout: num("E2E_TIMEOUT", 60_000),
  expect: { timeout: 20_000 },
  workers: num("E2E_WORKERS", 1),
  retries: num("E2E_RETRIES", 0),
  maxFailures: num("E2E_MAX_FAILURES", 5),
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    seed: defaultSeed,
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: channel ?? "chromium",
      use: { ...devices["Desktop Chrome"], ...(channel ? { channel } : {}), viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: "bun run dev",
    url: `http://localhost:${port}`,
    // Passed explicitly: nuxt.config.ts reads E2E_PORT.
    env: { E2E_PORT: String(port) },
    // Never test a server started by someone else (another work tree on the
    // same port): a taken port is an error, pick another one with E2E_PORT.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
