import { execFileSync } from "node:child_process";

import { chromium } from "@playwright/test";

import { MOCK_BUNDLE, PROJECT_DIR } from "./paths";

/** Bundle the browser-side mock once per run (plain IIFE for addInitScript). */
function bundleMock() {
  execFileSync(
    "bun",
    ["build", "e2e/mock/install.ts", "--target=browser", "--format=iife", `--outfile=${MOCK_BUNDLE}`],
    { cwd: PROJECT_DIR, stdio: "inherit" },
  );
}

/**
 * Warm a cold dev server before the first test. A dependency Vite finds only while serving the first page makes
 * it re-optimize and reload that page; the reload throws away what the test had set up in the page (the mock's
 * state), so the first test of a cold run failed at random. Open the app until a load ends without a reload
 * (bounded), so every test starts on a settled server.
 */
async function warmDevServer() {
  const port = process.env.E2E_PORT || "1420";
  const channel = process.env.E2E_CHANNEL || undefined;
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage();
    await page.addInitScript({ path: MOCK_BUNDLE });
    let reloads = 0;
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) reloads++; });
    for (let attempt = 0; attempt < 8; attempt++) {
      reloads = 0;
      await page.goto(`http://localhost:${port}/`, { waitUntil: "load" });
      await page.waitForLoadState("networkidle").catch(() => {});
      await page.waitForTimeout(2_000);
      if (reloads === 1) return; // only our own goto: nothing reloaded the page
    }
  } finally {
    await browser.close();
  }
}

export default async function globalSetup() {
  bundleMock();
  await warmDevServer();
}
