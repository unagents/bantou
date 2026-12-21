import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

// The same checks as packages/desktop/e2e/agent-plugins.spec.ts, on the web (the fake center answers the same catalog and refuses writes of a key that is not desktop).
const open = async (page: Page) => {
  await page.getByTestId("open-center").click();
  await page.getByRole("tab", { name: "エージェントプラグイン管理" }).click();
  await expect(page.getByTestId("agent-plugins")).toBeVisible();
};
let initial: Record<string, unknown>[] | undefined;
const row = (page: Page, id: string) => page.locator(`[data-testid=agent-plugin-row][data-plugin-id=${id}]`);

export function agentPluginsTests(prefix: string, size: { width: number; height: number }) {
  test.describe(`${prefix} エージェントプラグイン管理 (web)`, () => {
    test.beforeEach(async ({ page, stack }) => {
      await page.setViewportSize(size);
      stack.setSessions(["alpha"]);
      stack.setClientKind("desktop");
      initial ??= structuredClone(stack.agentPlugins); // the stack lives for the worker: start each test from the first catalog
      stack.agentPlugins.splice(0, stack.agentPlugins.length, ...structuredClone(initial));
    });
    test.afterEach(({ stack }) => stack.setClientKind("desktop"));

    test("lists adopted version, preparing and the failure reason", async ({ page }) => {
      await page.goto("/");
      await open(page);
      await expect(page.getByTestId("agent-plugin-row")).toHaveCount(3);
      await expect(row(page, "codex").getByTestId("agent-plugin-version")).toContainText("1.2.0");
      await expect(row(page, "fresh").getByTestId("agent-plugin-version")).toContainText("準備中");
      await expect(row(page, "codex").getByTestId("agent-plugin-models")).toContainText("GPT-5（既定）");
      await expect(row(page, "codex").getByTestId("agent-plugin-lastcheck")).toBeVisible();
      await expect(row(page, "codex").getByTestId("agent-plugin-update-error")).toContainText("manifest が読めない");
      await expect(row(page, "fresh").getByTestId("agent-plugin-models")).toHaveCount(0);
      await row(page, "codex").getByTestId("agent-plugin-edit").click();
      await expect(row(page, "codex").getByTestId("agent-plugin-setting-retries")).toHaveValue("3");
      await expect(row(page, "broken").getByTestId("agent-plugin-state")).toHaveAttribute("data-state", "failed");
      await expect(row(page, "broken").getByTestId("agent-plugin-error")).toContainText("no release found");
      await expect(page.getByTestId("agent-plugins-readonly")).toHaveCount(0);
    });

    test("adds an npm and a Release plugin", async ({ page, stack }) => {
      await page.goto("/");
      await open(page);
      await page.getByTestId("agent-plugin-add-id").fill("npmone");
      await page.getByTestId("agent-plugin-add-kind").selectOption({ index: 0 });
      await page.getByTestId("agent-plugin-add-package").fill("@a/npmone");
      await page.getByTestId("agent-plugin-add-submit").click();
      await expect(row(page, "npmone")).toBeVisible();
      await page.getByTestId("agent-plugin-add-id").fill("relone");
      await page.getByTestId("agent-plugin-add-kind").selectOption("github-release");
      await page.getByTestId("agent-plugin-add-repo").fill("x/relone");
      await page.getByTestId("agent-plugin-add-submit").click();
      await expect(row(page, "relone")).toBeVisible();
      const added = stack.agentPlugins.filter((p) => ["npmone", "relone"].includes(String(p.pluginId))).map((p) => p.source);
      expect(added).toEqual([
        { type: "npm", registry: "npmjs", package: "@a/npmone" },
        { type: "release", provider: "github", repo: "x/relone", tagPrefix: "v" },
      ]);
    });

    test("enable / disable and remove with a confirmation", async ({ page, stack }) => {
      await page.goto("/");
      await open(page);
      await row(page, "codex").getByTestId("agent-plugin-toggle").click();
      await expect(row(page, "codex").getByTestId("agent-plugin-enabled")).toHaveText("無効");
      expect(stack.agentPlugins.find((p) => p.pluginId === "codex")!.enabled).toBe(false);
      await row(page, "codex").getByTestId("agent-plugin-toggle").click();
      await expect(row(page, "codex").getByTestId("agent-plugin-enabled")).toHaveText("有効");
      await row(page, "broken").getByTestId("agent-plugin-remove").click();
      await row(page, "broken").getByTestId("agent-plugin-remove-no").click();
      await expect(row(page, "broken")).toBeVisible();
      await row(page, "broken").getByTestId("agent-plugin-remove").click();
      await row(page, "broken").getByTestId("agent-plugin-remove-yes").click();
      await expect(row(page, "broken")).toHaveCount(0);
    });

    test("a key that is not desktop: read-only from the start, with the reason", async ({ page, stack }) => {
      stack.setClientKind("mcp");
      await page.goto("/");
      await open(page);
      await expect(page.getByTestId("agent-plugin-row")).toHaveCount(3);
      await expect(page.getByTestId("agent-plugins-readonly")).toBeVisible();
      await expect(page.getByTestId("agent-plugin-actions")).toHaveCount(0);
      await expect(page.getByTestId("agent-plugin-add")).toHaveCount(0);
    });
  });
}
