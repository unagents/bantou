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
    await expect(sideRow(page, first)).toHaveAttribute("aria-current", "true");
    await expect.poll(() => requests(page)).toEqual([first]);
    await expect(loading(page)).toBeVisible();
    await release(page, first);
    await expect(items(page)).toHaveText(["z-first-change", "a-another-change"]);

    await pickSession(page, second);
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
    await expect.poll(() => requests(page)).toEqual([first]);
    await expect(loading(page)).toBeVisible();
    await release(page, first);
    await expect(page.getByTestId("changes-empty")).toBeVisible();

    await pickSession(page, second);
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
      await expect.poll(() => requests(page)).toEqual([first]);
      await pickSession(page, second);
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
    await expect(items(page)).toHaveText(["tile-one", "tile-two"]);
    await expect(page.getByTestId("changes-error")).toHaveCount(0);
  });
});
