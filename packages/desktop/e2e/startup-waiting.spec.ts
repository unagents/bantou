import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  inputs: { session: string; data: string }[];
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason: string, name: string) => void;
  centerWithoutInputLock: boolean;
  outputStarts: { session: string }[];
  sessionOutput: (session: string, id: number, text: string) => void;
};
const mock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const SESSION = "agent-messenger";
const set = (page: Page, state: string, activity: string | null) =>
  mock(
    page,
    (m, a) => {
      const s = m.centerSessions.find((x) => x.name === "agent-messenger");
      if (s) Object.assign(s, { state: a.state, activity: a.activity, activityAt: a.activity ? "2026-12-08T10:00:00.000Z" : null });
      m.centerSessionsChanged("activity", "agent-messenger");
    },
    { state, activity },
  );
const band = (page: Page) => page.getByTestId("terminal-startup-waiting");
const sleepBtn = (page: Page) => page.locator(`[data-testid=session-sleep][data-name=${SESSION}]`);
const mark = (page: Page) => sideRow(page, SESSION).getByTestId("session-activity");
const open = async (page: Page) => {
  await page.goto("/");
  await expect.poll(() => mock(page, (m) => m.outputStarts.at(-1)?.session)).toBe(SESSION);
};

test("starting + needs-input: the row says 返答待ち, the band shows over an uncovered terminal, typing goes, sleep says why; gone when answered", async ({ page }) => {
  await open(page);
  await set(page, "starting", "needs-input");
  await expect(mark(page)).toHaveAttribute("data-activity", "needs-input");
  await expect(mark(page)).toHaveAttribute("title", /返答待ち/);
  await expect(page.getByTestId("session-activity-summary-needs-input")).toBeVisible();
  await expect(band(page)).toContainText("起動の途中で止まっています。下の画面を確かめてください");
  await mock(page, (m) => m.sessionOutput("agent-messenger", 950, "Do you trust the files in this folder? (y/n)\r\n"));
  await expect(page.locator('[data-testid="terminal"] .xterm-rows')).toContainText("Do you trust");
  await expect(sleepBtn(page)).toBeDisabled();
  await expect(sleepBtn(page)).toHaveAttribute("title", /起動の途中で止まっている。端末の画面を確かめるのが先/);
  await page.getByTestId("terminal").click();
  await page.keyboard.type("y");
  await expect.poll(() => mock(page, (m) => m.inputs.map((i) => atob(i.data)).join(""))).toBe("y");
  await page.screenshot({ path: resolve(import.meta.dirname, "../../../reports/startup-waiting.png") });
  // answered: the center goes on to connected / idle
  await set(page, "connected", "idle");
  await expect(band(page)).toHaveCount(0);
  await expect(mark(page)).toHaveAttribute("data-activity", "idle");
  await expect(sleepBtn(page)).toBeEnabled();
});

test("an ordinary starting session shows nothing of it", async ({ page }) => {
  await open(page);
  await set(page, "starting", null);
  await expect(band(page)).toHaveCount(0);
  await expect(mark(page)).toHaveCount(0);
  await set(page, "starting", "idle");
  await expect(band(page)).toHaveCount(0);
  await expect(mark(page)).toHaveCount(0);
});

test("a connected needs-input session has no startup band; an older desktop query (no inputLocked) still lists the stalled row", async ({ page }) => {
  await open(page);
  await set(page, "connected", "needs-input");
  await expect(mark(page)).toHaveAttribute("data-activity", "needs-input");
  await expect(band(page)).toHaveCount(0);
  await mock(page, (m) => void (m.centerWithoutInputLock = true));
  await pickSession(page, "careery");
  await set(page, "starting", "needs-input");
  await expect(mark(page)).toHaveAttribute("data-activity", "needs-input");
});
