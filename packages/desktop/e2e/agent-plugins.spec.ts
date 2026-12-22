import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { approvalKeyKind: "desktop" | "mcp"; agentPlugins: { pluginId: string; enabled: boolean; source: Record<string, unknown> }[] };
/** Run `fn(mock)` in the page. `fn` is serialized: it must not capture anything. */
const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;

const open = async (page: Page) => {
  await page.getByTestId("open-center").click();
  await page.getByRole("tab", { name: "エージェントプラグイン管理" }).click();
  await expect(page.getByTestId("agent-plugins")).toBeVisible();
};
const row = (page: Page, id: string) => page.locator(`[data-testid=agent-plugin-row][data-plugin-id=${id}]`);

test.describe("エージェントプラグイン管理 (desktop)", () => {
  test.use({ seed: boardSeed });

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

    // #84: per-server applied revision / master match / preparation state
    await expect(page.getByTestId("agent-plugin-sync-server")).toHaveCount(2);
    const a = page.locator("[data-testid=agent-plugin-sync-server][data-server=srv-a]");
    const b = page.locator("[data-testid=agent-plugin-sync-server][data-server=srv-b]");
    await expect(a.getByTestId("agent-plugin-sync-applied")).toHaveText("適用 rev 1");
    await expect(a.getByTestId("agent-plugin-sync-match")).toHaveText("マスタと一致");
    await expect(b.getByTestId("agent-plugin-sync-match")).toHaveText("マスタと不一致");
    await expect(b.getByTestId("agent-plugin-sync-notified")).toContainText("rev 1");
    await expect(b.locator("[data-plugin-id=fresh]").getByTestId("agent-plugin-sync-state")).toHaveAttribute("data-state", "preparing");
    await expect(b.locator("[data-plugin-id=broken]").getByTestId("agent-plugin-sync-state")).toHaveAttribute("data-state", "failed");
    await expect(b.locator("[data-plugin-id=broken]").getByTestId("agent-plugin-sync-reason")).toContainText("sha256 が合わない");
  });

  test("adds a plugin by its versions URL", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await page.getByTestId("agent-plugin-add-id").fill("urlone");
    await page.getByTestId("agent-plugin-add-url").fill("https://example.test/urlone/versions.json");
    await page.getByTestId("agent-plugin-add-submit").click();
    await expect(row(page, "urlone")).toBeVisible();
    const added = await mock(page, (m) => m.agentPlugins.filter((p) => p.pluginId === "urlone").map((p) => p.source));
    expect(added).toEqual([{ type: "https", url: "https://example.test/urlone/versions.json" }]);
  });

  test("enable / disable and remove with a confirmation", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await row(page, "codex").getByTestId("agent-plugin-toggle").click();
    await expect(row(page, "codex").getByTestId("agent-plugin-enabled")).toHaveText("無効");
    expect(await mock(page, (m) => m.agentPlugins.find((p) => p.pluginId === "codex")!.enabled)).toBe(false);
    await row(page, "codex").getByTestId("agent-plugin-toggle").click();
    await expect(row(page, "codex").getByTestId("agent-plugin-enabled")).toHaveText("有効");
    await row(page, "broken").getByTestId("agent-plugin-remove").click();
    await row(page, "broken").getByTestId("agent-plugin-remove-no").click();
    await expect(row(page, "broken")).toBeVisible();
    await row(page, "broken").getByTestId("agent-plugin-remove").click();
    await row(page, "broken").getByTestId("agent-plugin-remove-yes").click();
    await expect(row(page, "broken")).toHaveCount(0);
  });

  test("a key that is not desktop: read-only from the start, with the reason", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => void (m.approvalKeyKind = "mcp"));
    await open(page);
    await expect(page.getByTestId("agent-plugin-row")).toHaveCount(3);
    await expect(page.getByTestId("agent-plugins-readonly")).toBeVisible();
    await expect(page.getByTestId("agent-plugin-actions")).toHaveCount(0);
    await expect(page.getByTestId("agent-plugin-add")).toHaveCount(0);
  });
});
