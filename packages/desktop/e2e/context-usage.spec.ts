import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[] };

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)(
        (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__,
        a,
      ),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

type Usage = { usedTokens: number; windowTokens: number | null; percent: number | null; updatedAt: string };
const setUsage = (page: Page, name: string, usage: Usage | null) =>
  withMock(
    page,
    (m, a) => {
      const s = m.centerSessions.find((x) => x.name === a.name);
      if (s) s.contextUsage = a.usage;
    },
    { name, usage },
  );
const setAgent = (page: Page, name: string, agent: string) =>
  withMock(
    page,
    (m, a) => {
      const s = m.centerSessions.find((x) => x.name === a.name);
      if (s) Object.assign(s, { agent: a.agent, agentId: a.agent, agentName: a.agent });
    },
    { name, agent },
  );
const JAI = (tokens: number): Usage => ({ usedTokens: tokens, windowTokens: null, percent: null, updatedAt: "2026-11-03T10:00:00.000Z" });
/** Any click in the window re-reads the center first. */
const act = (page: Page) => page.locator("header h1").click();

const side = (page: Page, name: string) => sideRow(page, name).getByTestId("context-usage");
/** The bar above the selected session's terminal. */
const header = (page: Page, name: string) => page.locator(`[data-testid="session-bar"][data-session="${name}"]`).getByTestId("context-usage");

test.describe("context usage", () => {
  test.use({ seed: boardSeed });

  test("shown on the side row ('42%' only) and the selected session's bar ('ctx 42% 84k/200k')", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await expect(side(page, "careery")).toHaveCount(0);
    await setUsage(page, "careery", { usedTokens: 84_000, windowTokens: 200_000, percent: 42, updatedAt: "2026-11-03T10:00:00.000Z" });
    await act(page);
    await expect(side(page, "careery")).toHaveText("42%");
    await expect(side(page, "careery")).toHaveAttribute("title", /84k\/200k/);
    await expect(side(page, "careery")).toHaveAttribute("data-level", "normal");
    await expect(header(page, "careery")).toHaveText("ctx 42% 84k/200k");
    await expect(header(page, "careery")).toHaveAttribute("data-level", "normal");
    // header tooltip is unchanged (no tokens); the side tooltip has them
    await expect(header(page, "careery")).toHaveAttribute("title", "コンテキスト使用量（2026-11-03T10:00:00.000Z 時点）");
    // other sessions without usage show nothing
    await expect(side(page, "stroke-board")).toHaveCount(0);
  });

  test("80% and over is shown in the warning level", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await setUsage(page, "careery", { usedTokens: 160_000, windowTokens: 200_000, percent: 80, updatedAt: "2026-11-03T10:00:00.000Z" });
    await act(page);
    await expect(side(page, "careery")).toHaveText("80%");
    await expect(side(page, "careery")).toHaveAttribute("data-level", "warn");
    await expect(header(page, "careery")).toHaveAttribute("data-level", "warn");
    await setUsage(page, "careery", { usedTokens: 159_000, windowTokens: 200_000, percent: 79.4, updatedAt: "2026-11-03T10:01:00.000Z" });
    await act(page);
    await expect(side(page, "careery")).toHaveAttribute("data-level", "normal");
  });

  test("window unknown: side row shows nothing, the bar shows tokens only", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await setUsage(page, "careery", { usedTokens: 805_882, windowTokens: null, percent: null, updatedAt: "2026-11-03T10:00:00.000Z" });
    await act(page);
    await expect(side(page, "careery")).toHaveCount(0);
    await expect(header(page, "careery")).toHaveText("ctx 805.9k");
    await expect(header(page, "careery")).toHaveAttribute("data-level", "normal");
  });

  test("hidden again when the center sends null", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await setUsage(page, "careery", { usedTokens: 1000, windowTokens: 1_000_000, percent: 0.1, updatedAt: "2026-11-03T10:00:00.000Z" });
    await act(page);
    await expect(side(page, "careery")).toHaveText("0%");
    await setUsage(page, "careery", null);
    await act(page);
    await expect(side(page, "careery")).toHaveCount(0);
    await expect(header(page, "careery")).toHaveCount(0);
  });

  test.describe("JAI", () => {
    test("shows 'ctx 12.4K' in the bar: reading name, no meter / percent / warning; the side row is unchanged; no second copy", async ({ page }) => {
      await page.goto("/");
      await pickSession(page, "careery");
      await setAgent(page, "careery", "jai");
      await setUsage(page, "careery", JAI(12_440));
      await act(page);
      const h = header(page, "careery");
      await expect(h).toHaveText("ctx 12.4K");
      await expect(h).toHaveAttribute("title", "JAIの直近の入力: 12,440トークン");
      await expect(h).toHaveAttribute("aria-label", "JAIの直近の入力: 12,440トークン");
      await expect(h).toHaveAttribute("data-variant", "jai");
      await expect(h).not.toHaveAttribute("data-level", /.*/);
      await expect(page.locator('[role="meter"], [role="progressbar"]')).toHaveCount(0);
      await expect(h).not.toContainText("%");
      await expect(h).not.toHaveClass(/text-warning|text-error/);
      // the sidebar shows nothing new (no row of any session shows a usage)
      await expect(side(page, "careery")).toHaveCount(0);
      // the value appears once: the conversation band has no second "context" text
      await expect(page.getByTestId("status-context")).toHaveCount(0);
      await expect(page.getByText("12.4K")).toHaveCount(1);
    });

    test("0 is '0K'; a value with a window or percent is not shown; null removes it", async ({ page }) => {
      await page.goto("/");
      await pickSession(page, "careery");
      await setAgent(page, "careery", "jai");
      await setUsage(page, "careery", JAI(0));
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 0K");
      await setUsage(page, "careery", JAI(1_000));
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 1K");
      await setUsage(page, "careery", { usedTokens: 84_000, windowTokens: 200_000, percent: 42, updatedAt: "2026-11-03T10:00:00.000Z" });
      await act(page);
      await expect(header(page, "careery")).toHaveCount(0);
      await expect(page.getByTestId("status-context")).toHaveCount(0);
      await setUsage(page, "careery", JAI(500));
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 0.5K");
      await setUsage(page, "careery", null);
      await act(page);
      await expect(header(page, "careery")).toHaveCount(0);
      await expect(page.getByTestId("session-remote-open")).toBeVisible();
    });

    test("switching sessions never shows another JAI session's value", async ({ page }) => {
      await page.goto("/");
      await pickSession(page, "careery");
      await setAgent(page, "careery", "jai");
      await setAgent(page, "stroke-board", "jai");
      await setUsage(page, "careery", JAI(12_440));
      await setUsage(page, "stroke-board", null);
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 12.4K");
      await pickSession(page, "stroke-board");
      await expect(page.locator('[data-testid="session-bar"][data-session="stroke-board"]')).toBeVisible();
      await expect(page.getByTestId("context-usage")).toHaveCount(0);
      await setUsage(page, "stroke-board", JAI(3_050));
      await act(page);
      await expect(header(page, "stroke-board")).toHaveText("ctx 3.1K");
      await pickSession(page, "careery");
      await expect(header(page, "careery")).toHaveText("ctx 12.4K");
    });

    test("Claude and Codex keep the existing bar", async ({ page }) => {
      await page.goto("/");
      await pickSession(page, "careery");
      await setUsage(page, "careery", { usedTokens: 84_000, windowTokens: 200_000, percent: 42, updatedAt: "2026-11-03T10:00:00.000Z" });
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 42% 84k/200k");
      await setAgent(page, "careery", "codex");
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 42% 84k/200k");
      await expect(header(page, "careery")).toHaveAttribute("title", "コンテキスト使用量（2026-11-03T10:00:00.000Z 時点）");
      await setUsage(page, "careery", { usedTokens: 805_882, windowTokens: null, percent: null, updatedAt: "2026-11-03T10:00:00.000Z" });
      await act(page);
      await expect(header(page, "careery")).toHaveText("ctx 805.9k");
      await expect(side(page, "careery")).toHaveCount(0);
    });
  });
});
