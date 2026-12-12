import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = {
  sessionChangesRequests: string[];
  sessionChangesResponses: string[];
  releaseSessionChanges: (session: string) => void;
};

const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.sessionChangesRequests);

const responses = (page: Page) =>
  page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.sessionChangesResponses);

const release = (page: Page, session: string) =>
  page.evaluate((name) => (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.releaseSessionChanges(name), session);

const items = (page: Page) => page.getByTestId("changes-item");
const dialog = (page: Page) => page.getByRole("dialog");
/** The changes are in a dialog opened from the session bar's "Changes" button (the main screen has two columns). */
const openChanges = async (page: Page) => {
  await page.getByTestId("session-bar").getByTestId("session-changes-open").click();
  await expect(dialog(page)).toBeVisible();
  // wait for the opening animation (a scaled dialog would give scaled sizes)
  await expect.poll(() => dialog(page).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
};
/** The dialog is modal: close it (Esc) before picking another session in the list. */
const closeChanges = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
};
const loading = (page: Page) => page.getByTestId("changes-loading");
const first = "agent-messenger";
const second = "careery";
const seed = { ...boardSeed, sessions: [first, second] };

test.describe("fetching changes by selection", () => {
  test.use({
    seed: {
      ...seed,
      sessionChanges: {
        [first]: { names: ["z-first-change", "a-another-change"], held: true },
        [second]: { names: ["second-session-change"], held: true },
      },
    },
  });

  test("automatically loads the first session, then clears its changes while loading the next session", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(sideRow(page, first)).toHaveAttribute("aria-current", "true");
    await expect.poll(() => requests(page)).toEqual([first]);
    await expect(loading(page)).toBeVisible();
    await release(page, first);
    await expect(items(page)).toHaveText(["z-first-change", "a-another-change"]);

    await closeChanges(page);
    await pickSession(page, second);
    await openChanges(page);
    await expect.poll(() => requests(page)).toEqual([first, second]);
    await expect(loading(page)).toBeVisible();
    await expect(items(page)).toHaveCount(0);
    await release(page, second);
    await expect(items(page)).toHaveText(["second-session-change"]);
  });
});

test.describe("no sessions", () => {
  test.use({ seed: { ...boardSeed, sessions: [] } });

  test("does not request changes after the session list resolves empty", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("center にセッションが無い。名前を付けて作成する。")).toBeVisible();
    await expect(page.getByRole("button", { name: "セッション追加" }).last()).toBeEnabled();
    await expect(page.getByTestId("side-row")).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
  });
});

test.describe("empty and failed change responses", () => {
  test.use({
    seed: {
      ...seed,
      sessionChanges: {
        [first]: { names: [], held: true },
        [second]: { error: "openspec unavailable", held: true },
      },
    },
  });

  test("shows empty and error states after their requests finish", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect.poll(() => requests(page)).toEqual([first]);
    await expect(loading(page)).toBeVisible();
    await release(page, first);
    await expect(page.getByTestId("changes-empty")).toBeVisible();

    await closeChanges(page);
    await pickSession(page, second);
    await openChanges(page);
    await expect.poll(() => requests(page)).toEqual([first, second]);
    await expect(loading(page)).toBeVisible();
    await expect(page.getByTestId("changes-empty")).toHaveCount(0);
    await release(page, second);
    await expect(page.getByTestId("changes-error")).toBeVisible();
    await expect(items(page)).toHaveCount(0);
  });
});

for (const stale of [
  { label: "success", names: ["stale-change"] },
  { label: "failure", error: "late error" },
]) {
  test.describe(`out-of-order ${stale.label}`, () => {
    test.use({
      seed: {
        ...seed,
        sessionChanges: {
          [first]: { ...stale, held: true },
          [second]: { names: ["current-change"] },
        },
      },
    });

    test("keeps the current changes when the previous request responds last", async ({ page }) => {
      await page.goto("/");
      await openChanges(page);
      await expect.poll(() => requests(page)).toEqual([first]);
      await closeChanges(page);
      await pickSession(page, second);
      await openChanges(page);
      await expect(items(page)).toHaveText(["current-change"]);
      await release(page, first);
      await expect.poll(() => responses(page)).toEqual([second, first]);
      await expect(items(page)).toHaveText(["current-change"]);
      await expect(page.getByTestId("changes-error")).toHaveCount(0);
    });
  });
}

test.describe("change tiles", () => {
  test.use({
    seed: { ...seed, sessions: [first], sessionChanges: { [first]: { names: ["tile-one", "tile-two"] } } },
  });

  test("render as rounded tiles with a gap and a single-line name (no request title: one tier)", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(2);
    const a = items(page).nth(0);
    const b = items(page).nth(1);
    expect(await a.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("6px");
    const boxA = (await a.boundingBox())!;
    const boxB = (await b.boundingBox())!;
    expect(boxB.y - (boxA.y + boxA.height)).toBeGreaterThanOrEqual(4);
    await expect(a.getByTestId("changes-item-title")).toHaveCount(0);
    await expect(a.getByTestId("changes-item-name")).toHaveText("tile-one");
    await expect(a.getByTestId("changes-item-name")).toHaveAttribute("title", "tile-one");
  });
});

test.describe("change tiles with a request title", () => {
  test.use({
    seed: {
      ...seed,
      sessions: [first],
      sessionChanges: { [first]: { names: ["tile-one", "tile-two"], titles: { "tile-one": "依頼のタイトル（上段）" } } },
    },
  });

  test("show the title above a smaller change name; a tile without one keeps a single tier", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(2);
    const a = items(page).nth(0);
    await expect(a.getByTestId("changes-item-title")).toHaveText("依頼のタイトル（上段）");
    await expect(a.getByTestId("changes-item-name")).toHaveText("tile-one");
    const titleBox = (await a.getByTestId("changes-item-title").boundingBox())!;
    const nameBox = (await a.getByTestId("changes-item-name").boundingBox())!;
    expect(nameBox.y).toBeGreaterThan(titleBox.y);
    const size = (id: string) => a.getByTestId(id).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(await size("changes-item-name")).toBeLessThan(await size("changes-item-title"));
    await expect(items(page).nth(1).getByTestId("changes-item-title")).toHaveCount(0);
    if (process.env.TILE_SHOT) await page.getByTestId("changes-panel").screenshot({ path: process.env.TILE_SHOT });
  });
});

test.describe("a center older than the title field", () => {
  test.use({
    seed: { ...seed, sessions: [first], centerWithoutChangeTitle: true, sessionChanges: { [first]: { names: ["tile-one", "tile-two"] } } },
  });

  test("still lists the changes (the title query is rejected, the names-only query answers)", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveText(["tile-one", "tile-two"]);
    await expect(page.getByTestId("changes-error")).toHaveCount(0);
  });
});

// ---- status badges and the 15 s refresh ----

type StatusMock = Mock & { setSessionChanges: (session: string, reply: unknown) => void };

const setChanges = (page: Page, session: string, reply: unknown) =>
  page.evaluate(
    ([name, r]) => (window as unknown as { __BANTOU_MOCK__: StatusMock }).__BANTOU_MOCK__.setSessionChanges(name as string, r),
    [session, reply] as const,
  );

/** Pretends the window is hidden or visible (document.visibilityState) and fires visibilitychange. */
const setWindowVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "visible" : "hidden") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

const badge = (page: Page, index: number) => items(page).nth(index).getByTestId("changes-item-status");
const REFRESH_MS = 15_000;

test.describe("status badges", () => {
  test.use({
    seed: {
      ...seed,
      sessions: [first],
      sessionChanges: {
        [first]: {
          names: ["c-todo", "c-plan", "c-doing", "c-done", "c-none", "c-unknown"],
          statuses: { "c-todo": "todo", "c-plan": "plan", "c-doing": "doing", "c-done": "done", "c-unknown": "blocked" },
        },
      },
    },
  });

  test("show the four values as they are, each in its own colour; no status or an unknown one shows no badge", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(6);
    const values = ["todo", "plan", "doing", "done"];
    const colours: string[] = [];
    for (const [i, value] of values.entries()) {
      await expect(badge(page, i)).toHaveText(value);
      await expect(badge(page, i)).toHaveAttribute("data-status", value);
      colours.push(await badge(page, i).evaluate((el) => getComputedStyle(el).color));
    }
    expect(new Set(colours).size).toBe(4);
    await expect(badge(page, 4)).toHaveCount(0);
    await expect(badge(page, 5)).toHaveCount(0);
    await expect(page.getByTestId("changes-error")).toHaveCount(0);
    if (process.env.TILE_SHOT) await page.getByTestId("changes-panel").screenshot({ path: process.env.TILE_SHOT.replace(/\.png$/, "-status.png") });
  });
});

test.describe("status badge with a long title in the changes dialog", () => {
  const long = "とても長い依頼のタイトル".repeat(8);
  test.use({
    seed: {
      ...seed,
      sessions: [first],
      sessionChanges: {
        [first]: {
          names: [`a-very-long-change-name-${"x".repeat(80)}`, "short"],
          titles: { [`a-very-long-change-name-${"x".repeat(80)}`]: long },
          statuses: { [`a-very-long-change-name-${"x".repeat(80)}`]: "doing", short: "done" },
        },
      },
    },
  });

  test("the title is truncated and the badge keeps its full, fixed width inside the tile", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(2);
    const tile = (await items(page).nth(0).boundingBox())!;
    const b = (await badge(page, 0).boundingBox())!;
    const shortBadge = (await badge(page, 1).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(tile.x);
    expect(b.x + b.width).toBeLessThanOrEqual(tile.x + tile.width);
    expect(b.width).toBe(shortBadge.width);
    expect(await badge(page, 0).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(badge(page, 0)).toBeInViewport({ ratio: 1 });
    const title = items(page).nth(0).getByTestId("changes-item-title");
    expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const titleBox = (await title.boundingBox())!;
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(b.x);
  });
});

/**
 * Install the fake clock and stop it from ticking in real time, so only fastForward moves it
 * (otherwise opening the dialog and scrolling can eat into the margin before the refresh).
 */
const freezeClock = async (page: Page) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
};

test.describe("refresh while the list is shown", () => {
  const many = Array.from({ length: 40 }, (_, i) => `change-${String(i).padStart(2, "0")}`);
  test.use({
    seed: {
      ...seed,
      sessions: [first],
      sessionChanges: { [first]: { names: many, titles: { "change-00": "旧タイトル" }, statuses: { "change-00": "todo" } } },
    },
  });

  test("status, title, added and removed changes appear after 15 s, without loading and without moving the scroll", async ({ page }) => {
    await freezeClock(page);
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(40);
    await expect(badge(page, 0)).toHaveText("todo");
    expect(await requests(page)).toEqual([first]);

    // in the dialog, the element that scrolls the list
    await dialog(page).evaluate((root) => {
      const scroller = [root, ...root.querySelectorAll("*")].reverse().find((el) => el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY));
      scroller?.setAttribute("data-e2e-scroller", "");
    });
    const list = dialog(page).locator("[data-e2e-scroller]");
    await list.evaluate((el) => { el.scrollTop = 200; });
    const scrolled = await list.evaluate((el) => el.scrollTop);
    expect(scrolled).toBeGreaterThan(0);

    const next = [...many.filter((n) => n !== "change-39"), "added-change"];
    await setChanges(page, first, {
      names: next,
      titles: { "change-00": "新タイトル" },
      statuses: { "change-00": "doing", "added-change": "plan" },
    });
    await page.clock.fastForward(REFRESH_MS - 1_000);
    expect(await requests(page)).toEqual([first]);
    await page.clock.fastForward(2_000);
    await expect.poll(() => requests(page)).toEqual([first, first]);
    await expect(badge(page, 0)).toHaveText("doing");
    await expect(items(page).nth(0).getByTestId("changes-item-title")).toHaveText("新タイトル");
    await expect(items(page).last().getByTestId("changes-item-name")).toHaveText("added-change");
    await expect(items(page).last().getByTestId("changes-item-status")).toHaveText("plan");
    await expect(page.getByTestId("changes-item-name").filter({ hasText: /^change-39$/ })).toHaveCount(0);
    await expect(items(page)).toHaveCount(40);
    await expect(loading(page)).toHaveCount(0);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(scrolled);
  });

  test("a hidden window is not refreshed; it is refreshed at once when visible again", async ({ page }) => {
    await freezeClock(page);
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(40);
    await setWindowVisible(page, false);
    await setChanges(page, first, { names: ["only-change"], statuses: { "only-change": "done" } });
    await page.clock.fastForward(REFRESH_MS * 3);
    expect(await requests(page)).toEqual([first]);
    await setWindowVisible(page, true);
    await expect.poll(() => requests(page)).toEqual([first, first]);
    await expect(page.getByTestId("changes-item-name")).toHaveText(["only-change"]);
    await expect(badge(page, 0)).toHaveText("done");
  });

  test("a failed refresh keeps the shown list; the next one replaces it", async ({ page }) => {
    await freezeClock(page);
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(40);
    await setChanges(page, first, { error: "openspec unavailable" });
    await page.clock.fastForward(REFRESH_MS + 1_000);
    await expect.poll(() => requests(page)).toEqual([first, first]);
    await expect(items(page)).toHaveCount(40);
    await expect(page.getByTestId("changes-error")).toHaveCount(0);
    await setChanges(page, first, { names: ["back-again"] });
    await page.clock.fastForward(REFRESH_MS + 1_000);
    await expect(page.getByTestId("changes-item-name")).toHaveText(["back-again"]);
  });
});

test.describe("a center older than the status field", () => {
  test.use({
    seed: {
      ...seed,
      sessions: [first],
      centerWithoutChangeStatus: true,
      sessionChanges: { [first]: { names: ["tile-one", "tile-two"], titles: { "tile-one": "依頼" }, statuses: { "tile-one": "doing" } } },
    },
  });

  test("still lists the changes with their titles and no badges (the status query is rejected, the one without status answers)", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(2);
    await expect(items(page).nth(0).getByTestId("changes-item-title")).toHaveText("依頼");
    await expect(page.getByTestId("changes-item-status")).toHaveCount(0);
    await expect(page.getByTestId("changes-error")).toHaveCount(0);
  });
});

// ---- the dialog's look ----

type DropMock = Mock & { centerDrop: (name: string) => void; centerSessionsChanged: (reason?: string | null, name?: string | null) => void };

/** The panel's own list (the element that should scroll inside the dialog): the panel's child that holds the items. */
const PANEL_LIST = "[data-testid=changes-panel] > div:has([data-testid=changes-item])";
const panelList = (page: Page) => dialog(page).locator(PANEL_LIST);

test.describe("the changes dialog with many changes", () => {
  const many = Array.from({ length: 40 }, (_, i) => `change-${String(i).padStart(2, "0")}`);
  test.use({ seed: { ...seed, sessionChanges: { [first]: { names: many } } } });

  test("the panel's list scrolls inside the dialog and the dialog's title stays in view", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(40);
    const list = panelList(page);
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const title = dialog(page).getByRole("heading", { name: `${first} の Changes` });
    const before = (await title.boundingBox())!;
    await list.hover();
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(items(page).last()).toBeInViewport();
    await expect(title).toBeInViewport({ ratio: 1 });
    expect((await title.boundingBox())!.y).toBe(before.y);
    // nothing else in the dialog scrolled (the list is the only scroller)
    expect(await dialog(page).evaluate((root, selector) => [root, ...root.querySelectorAll("*")].filter((el) => el.scrollTop > 0 && !el.matches(selector)).length, PANEL_LIST)).toBe(0);
  });

  test("the dialog has one title (the panel's own heading is not shown) and the panel has no left border", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveCount(40);
    await expect(dialog(page).getByRole("heading")).toHaveText([`${first} の Changes`]);
    expect(await dialog(page).getByTestId("changes-panel").evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe("0px");
  });
});

test.describe("the changes dialog follows the selection", () => {
  test.use({ seed: { ...seed, sessionChanges: { [first]: { names: ["one"] }, [second]: { names: ["two"] } } } });

  test("picking another session while it is open closes it", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveText(["one"]);
    // the dialog is modal: the row is clicked from script (as another way of picking would)
    await sideRow(page, second).dispatchEvent("click");
    await expect(page.getByTestId("session-bar")).toHaveAttribute("data-session", second);
    await expect(dialog(page)).toHaveCount(0);
  });

  test("the session leaving the list while it is open closes it", async ({ page }) => {
    await page.goto("/");
    await openChanges(page);
    await expect(items(page)).toHaveText(["one"]);
    await page.evaluate((name) => {
      const m = (window as unknown as { __BANTOU_MOCK__: DropMock }).__BANTOU_MOCK__;
      m.centerDrop(name);
      m.centerSessionsChanged("removed", name);
    }, first);
    await expect(sideRow(page, first)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
  });
});
