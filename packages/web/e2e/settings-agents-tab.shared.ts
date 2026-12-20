import { test, expect } from "./fixtures";

// AP14-30: saving the settings closes the dialog by design (SettingsDialog.save: `open.value = false`), so the center-tabs
// are gone after a save, and the saved value is kept. Not a flake: the earlier "tabs still found" runs only clicked inside the close transition.
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const CLAUDE = { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", color: "indigo", isNewSessionDefault: false };

export function agentsTabTests(prefix: string, size: { width: number; height: number }) {
  for (const released of [true, false]) {
    for (const before of ["none", "list-notice-before-save"] as const) {
      test(`${prefix} ${released ? "released" : "new"} ${before}: saving the common settings closes the dialog and keeps the value`, async ({ page, stack }) => {
        stack.setReleasedCenter(released);
        try {
          await page.setViewportSize(size);
          stack.setSessions(["alpha"]); stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentLoginSupported(true);
          stack.setNamedAgents([CLAUDE]); stack.setCenterSettings({ workerArgs: "--x" });
          await page.goto("/");
          await page.getByTestId("open-center").click();
          const tabs = page.getByTestId("center-tabs");
          await tabs.getByRole("tab", { name: "共通の設定", exact: true }).click();
          await page.getByTestId("center-worker-args").fill("--y");
          if (before === "list-notice-before-save") {
            await stack.pushSessionsEvent("created", "n1");
            await expect(tabs).toBeVisible(); // a list notice alone does not close the open dialog
          }
          await page.getByTestId("settings-save").click();
          await expect(tabs).toBeHidden();
          await page.getByTestId("open-center").click();
          await page.getByTestId("center-tabs").getByRole("tab", { name: "共通の設定", exact: true }).click();
          await expect(page.getByTestId("center-worker-args")).toHaveValue("--y");
        } finally {
          stack.setReleasedCenter(false);
        }
      });
    }
  }
}
