import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

// AP14-28: "after saving 共通の設定, the エージェント tab is not found on the same screen" — 10 runs per center version × timing.
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const CLAUDE = { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", color: "indigo", isNewSessionDefault: false };
const CODEX = { ...base, id: "codex", name: "codex", kind: "codex", color: "sky", isNewSessionDefault: false };
const RUNS = 10;

export function agentsTabTests(prefix: string, size: { width: number; height: number }) {
  for (const released of [true, false]) {
    for (const timing of ["right-after-save", "after-saved-notice", "after-list-notice"] as const) {
      test(`${prefix} ${released ? "released" : "new"} ${timing}: the agents tab is found after saving x${RUNS}`, async ({ page, stack }) => {
        stack.refused.clear(); stack.setReleasedCenter(released);
        await page.setViewportSize(size);
        let missing = 0;
        try {
          for (let i = 0; i < RUNS; i++) {
            stack.setSessions(["alpha"]);
            stack.setAgentsV2(true); stack.setAgents112(true);
            stack.setAgentLoginSupported(true);
            stack.setNamedAgents([CLAUDE, CODEX]);
            stack.setCenterSettings({ workerArgs: "--x" });
            await page.goto("/");
            await page.getByTestId("open-center").click();
            const tabs = page.getByTestId("center-tabs");
            await tabs.getByRole("tab", { name: "共通の設定", exact: true }).click();
            await page.getByTestId("center-worker-args").fill(`--y${i}`);
            await page.getByTestId("settings-save").click();
            if (timing !== "right-after-save") await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
            if (timing === "after-list-notice") { await stack.pushSessionsEvent("created", `n${i}`); await page.waitForTimeout(300); }
            const tab = tabs.getByRole("tab", { name: "エージェント" });
            try { await tab.click({ timeout: 5000 }); await expect(page.getByTestId("named-agents")).toBeVisible({ timeout: 5000 }); }
            catch { missing++; await page.screenshot({ path: `test-results/miss-${prefix}-${released}-${timing}-${i}.png` }); console.log("TABS", await tabs.innerText().catch(() => "?")); }
          }
        } finally {
          console.log(`RESULT ${prefix} ${released ? "released" : "new"} ${timing}: missing ${missing}/${RUNS} refused=` + JSON.stringify([...stack.refused].map(([k, n]) => [k.slice(0, 50), n])));
          stack.setReleasedCenter(false);
        }
        expect(missing).toBe(0);
      });
    }
  }
}
