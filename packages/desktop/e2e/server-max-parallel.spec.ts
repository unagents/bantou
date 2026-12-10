import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type M = {
  center: { enabled: boolean };
  serverMaxParallel: Record<string, unknown>[];
  serverMaxParallelUnsupported: boolean;
  serverMaxParallelRefusal: string | null;
  serverMaxParallelSetDelayMs: number;
  serverMaxParallelSetArgs: { server: string; maxParallel: number | null }[];
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);

const setArgs = (page: Page) => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.serverMaxParallelSetArgs);

const SERVERS = [
  { name: "srv-a", connected: true, supported: true, version: "0.1.80", maxParallel: { setting: null, default: 6, effective: 6 } },
  { name: "srv-b", connected: true, supported: true, version: "0.1.80", maxParallel: { setting: 3, default: 6, effective: 3 } },
  { name: "srv-off", connected: false, supported: false, version: null, maxParallel: null },
  { name: "srv-old", connected: true, supported: false, version: "0.1.70", maxParallel: null },
];

test.use({ seed: boardSeed });

async function open(page: Page, patch: Partial<M> = {}) {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; Object.assign(m, a); }, { serverMaxParallel: structuredClone(SERVERS), ...patch });
  await page.getByTestId("open-center").click();
  const sec = page.getByTestId("server-max-parallel");
  await expect(sec).toBeVisible();
  return sec;
}

const row = (page: Page, name: string) => page.locator(`[data-testid=server-max-parallel-row][data-name="${name}"]`);

test("one row per server: the value in effect (the default marked), the input and the save button", async ({ page }) => {
  const sec = await open(page);
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(4);
  await expect(row(page, "srv-a").getByTestId("server-max-parallel-current")).toHaveText("6（既定）");
  await expect(row(page, "srv-a").getByTestId("server-max-parallel-input")).toHaveValue("");
  await expect(row(page, "srv-b").getByTestId("server-max-parallel-current")).toHaveText("3");
  await expect(row(page, "srv-b").getByTestId("server-max-parallel-input")).toHaveValue("3");
  await expect(row(page, "srv-a").getByTestId("server-max-parallel-save")).toBeEnabled();
});

test("a server not connected and an older server cannot be changed", async ({ page }) => {
  await open(page);
  const off = row(page, "srv-off");
  await expect(off.getByTestId("server-max-parallel-state")).toHaveText("つながっていない");
  await expect(off.getByTestId("server-max-parallel-input")).toBeDisabled();
  await expect(off.getByTestId("server-max-parallel-save")).toBeDisabled();
  const old = row(page, "srv-old");
  await expect(old.getByTestId("server-max-parallel-state")).toContainText("版が古く変えられない");
  await expect(old.getByTestId("server-max-parallel-input")).toBeDisabled();
  await expect(old.getByTestId("server-max-parallel-save")).toBeDisabled();
});

test("save: the button waits while sending, then the row shows the answer; empty returns to the default", async ({ page }) => {
  await open(page, { serverMaxParallelSetDelayMs: 800 });
  const a = row(page, "srv-a");
  await a.getByTestId("server-max-parallel-input").fill("10");
  await a.getByTestId("server-max-parallel-save").click();
  await expect(a.getByTestId("server-max-parallel-save")).toBeDisabled();
  await expect(a.getByTestId("server-max-parallel-current")).toHaveText("10");
  await expect(a.getByTestId("server-max-parallel-save")).toBeEnabled();
  await a.getByTestId("server-max-parallel-input").fill("");
  await a.getByTestId("server-max-parallel-save").click();
  await expect(a.getByTestId("server-max-parallel-current")).toHaveText("6（既定）");
  expect(await setArgs(page)).toEqual([{ server: "srv-a", maxParallel: 10 }, { server: "srv-a", maxParallel: null }]);
  await expect(a.getByTestId("server-max-parallel-row-error")).toHaveCount(0);
});

test("ok:false shows the server's text in the row", async ({ page }) => {
  await open(page, { serverMaxParallelRefusal: "設定の file に書けない" });
  const b = row(page, "srv-b");
  await b.getByTestId("server-max-parallel-input").fill("4");
  await b.getByTestId("server-max-parallel-save").click();
  await expect(b.getByTestId("server-max-parallel-row-error")).toHaveText("設定の file に書けない");
  await expect(b.getByTestId("server-max-parallel-current")).toHaveText("3");
});

test("out of range or not an integer stops on the spot (nothing is sent)", async ({ page }) => {
  await open(page);
  const a = row(page, "srv-a");
  for (const v of ["0", "33", "2.5", "abc"]) {
    await a.getByTestId("server-max-parallel-input").fill(v);
    await a.getByTestId("server-max-parallel-save").click();
    await expect(a.getByTestId("server-max-parallel-row-error")).toContainText("1〜32 の整数");
  }
  expect(await setArgs(page)).toEqual([]);
  await expect(a.getByTestId("server-max-parallel-current")).toHaveText("6（既定）");
});

test("an older center: the section says so, the rest of the dialog stays", async ({ page }) => {
  const sec = await open(page, { serverMaxParallelUnsupported: true });
  await expect(sec.getByTestId("server-max-parallel-unsupported")).toContainText("center の版が古い");
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(0);
  await expect(page.getByTestId("center-conn-state")).toHaveText("connected");
  await expect(page.getByTestId("center-servers")).toBeVisible();
  await expect(page.getByTestId("center-error")).toHaveCount(0);
});
