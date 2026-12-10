import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

const shot = (file: string) => `${SHOT_DIR}/${file}`;

type M = {
  center: { enabled: boolean };
  serverMaxParallel: Record<string, unknown>[];
  serverMaxParallelUnsupported: boolean;
  serverMaxParallelRefusal: string | null;
  serverMaxParallelSetError: string | null;
  serverMaxParallelSetDelayMs: number;
  serverMaxParallelSetArgs: { server: string; maxParallel: number | null }[];
  serverMaxParallelBrokerError: string | null;
  serverMaxParallelReadDelayMs: number;
  serverMaxParallelReadError: string | null;
  serverMaxParallelReads: number;
  serverMaxParallelSetDelayByServer: Record<string, number>;
  serverMaxParallelRefusalState: { setting: number | null; default: number; effective: number } | null;
  serverMaxParallelOkWithoutValue: boolean;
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
  await expect(b.getByTestId("server-max-parallel-input")).toHaveValue("4");
});

test("ok:false with no state (the server's value not sent back): the value in effect stays, the input keeps what was typed", async ({ page }) => {
  await open(page, { serverMaxParallelRefusal: "設定の file に書けない", serverMaxParallelRefusalState: null });
  const a = row(page, "srv-a");
  await a.getByTestId("server-max-parallel-input").fill("9");
  await a.getByTestId("server-max-parallel-save").click();
  await expect(a.getByTestId("server-max-parallel-row-error")).toHaveText("設定の file に書けない");
  await expect(a.getByTestId("server-max-parallel-current")).toHaveText("6（既定）");
  await expect(a.getByTestId("server-max-parallel-input")).toHaveValue("9");
  expect(await setArgs(page)).toEqual([{ server: "srv-a", maxParallel: 9 }]);
});

test("the center refuses (a GraphQL error): the row shows its text, the value stays, the button comes back", async ({ page }) => {
  await open(page, { serverMaxParallelSetError: "server srv-b の答えが 15 秒で来ない" });
  const b = row(page, "srv-b");
  await b.getByTestId("server-max-parallel-input").fill("4");
  await b.getByTestId("server-max-parallel-save").click();
  await expect(b.getByTestId("server-max-parallel-row-error")).toContainText("server srv-b の答えが 15 秒で来ない");
  await expect(b.getByTestId("server-max-parallel-current")).toHaveText("3");
  await expect(b.getByTestId("server-max-parallel-save")).toBeEnabled();
  await expect(row(page, "srv-a").getByTestId("server-max-parallel-row-error")).toHaveCount(0);
  expect(await setArgs(page)).toEqual([{ server: "srv-b", maxParallel: 4 }]);
});

test("the center cannot ask the broker: the section says why, rows are 'unknown' (not 'not connected') and cannot be changed", async ({ page }) => {
  const why = "broker に聞けない: connect ECONNREFUSED";
  const rows = SERVERS.slice(0, 2).map((r) => ({ ...r, connected: false, maxParallel: null }));
  const sec = await open(page, { serverMaxParallel: rows, serverMaxParallelBrokerError: why });
  await expect(sec.getByTestId("server-max-parallel-broker-error")).toHaveText(why);
  await expect(sec.getByTestId("server-max-parallel-error")).toHaveCount(0);
  for (const name of ["srv-a", "srv-b"]) {
    const r = row(page, name);
    await expect(r.getByTestId("server-max-parallel-state")).toHaveText("つながっているか分からない");
    await expect(r.getByTestId("server-max-parallel-input")).toBeDisabled();
    await expect(r.getByTestId("server-max-parallel-save")).toBeDisabled();
  }
  await sec.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot("server-max-parallel-broker-error.png") });
});

test("the center cannot ask the broker and knows no server: the reason still shows (no row)", async ({ page }) => {
  const why = "broker に聞けない: connect ECONNREFUSED";
  const sec = await open(page, { serverMaxParallel: [], serverMaxParallelBrokerError: why });
  await expect(sec.getByTestId("server-max-parallel-broker-error")).toHaveText(why);
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(0);
  await expect(sec.getByTestId("server-max-parallel-none")).toBeVisible();
});

test("while reading: the section says it is loading, then the rows come", async ({ page }) => {
  const sec = await open(page, { serverMaxParallelReadDelayMs: 1500 });
  await expect(sec.getByTestId("server-max-parallel-loading")).toBeVisible();
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(0);
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(4);
  await expect(sec.getByTestId("server-max-parallel-loading")).toHaveCount(0);
});

test("a read failure other than an older center shows in the error line (not 'the center is old')", async ({ page }) => {
  const sec = await open(page, { serverMaxParallelReadError: "center の中で失敗した: boom" });
  await expect(sec.getByTestId("server-max-parallel-error")).toContainText("center の中で失敗した: boom");
  await expect(sec.getByTestId("server-max-parallel-unsupported")).toHaveCount(0);
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(0);
});

test("two rows saved at once: each answer lands in its own row", async ({ page }) => {
  await open(page, { serverMaxParallelSetDelayByServer: { "srv-a": 1200, "srv-b": 300 } });
  const a = row(page, "srv-a");
  const b = row(page, "srv-b");
  await a.getByTestId("server-max-parallel-input").fill("7");
  await b.getByTestId("server-max-parallel-input").fill("9");
  await a.getByTestId("server-max-parallel-save").click();
  await b.getByTestId("server-max-parallel-save").click();
  await expect(a.getByTestId("server-max-parallel-save")).toBeDisabled();
  await expect(b.getByTestId("server-max-parallel-current")).toHaveText("9");
  await expect(a.getByTestId("server-max-parallel-save")).toBeDisabled();
  await expect(a.getByTestId("server-max-parallel-current")).toHaveText("7");
  await expect(b.getByTestId("server-max-parallel-current")).toHaveText("9");
  await expect(a.getByTestId("server-max-parallel-input")).toHaveValue("7");
  await expect(b.getByTestId("server-max-parallel-input")).toHaveValue("9");
  expect(await setArgs(page)).toEqual([{ server: "srv-a", maxParallel: 7 }, { server: "srv-b", maxParallel: 9 }]);
});

test("the input is tidied before it is sent: ' 5 ', '06' and full-width '１０'", async ({ page }) => {
  await open(page);
  const a = row(page, "srv-a");
  for (const [v, want] of [[" 5 ", "5"], ["06", "6"], ["１０", "10"]] as const) {
    await a.getByTestId("server-max-parallel-input").fill(v);
    await a.getByTestId("server-max-parallel-save").click();
    await expect(a.getByTestId("server-max-parallel-current")).toHaveText(want);
    await expect(a.getByTestId("server-max-parallel-input")).toHaveValue(want);
  }
  expect(await setArgs(page)).toEqual([{ server: "srv-a", maxParallel: 5 }, { server: "srv-a", maxParallel: 6 }, { server: "srv-a", maxParallel: 10 }]);
  await expect(a.getByTestId("server-max-parallel-row-error")).toHaveCount(0);
});

test("Enter in the input saves", async ({ page }) => {
  await open(page);
  const b = row(page, "srv-b");
  await b.getByTestId("server-max-parallel-input").fill("8");
  await b.getByTestId("server-max-parallel-input").press("Enter");
  await expect(b.getByTestId("server-max-parallel-current")).toHaveText("8");
  expect(await setArgs(page)).toEqual([{ server: "srv-b", maxParallel: 8 }]);
});

test("ok:false with the server's state now: the row takes that value and shows the text", async ({ page }) => {
  await open(page, { serverMaxParallelRefusal: "設定の file に書けない", serverMaxParallelRefusalState: { setting: 5, default: 6, effective: 5 } });
  const b = row(page, "srv-b");
  await b.getByTestId("server-max-parallel-input").fill("4");
  await b.getByTestId("server-max-parallel-save").click();
  await expect(b.getByTestId("server-max-parallel-row-error")).toHaveText("設定の file に書けない");
  await expect(b.getByTestId("server-max-parallel-current")).toHaveText("5");
  await expect(b.getByTestId("server-max-parallel-input")).toHaveValue("4");
});

test("ok:true without a value: the row says the server's answer has no value", async ({ page }) => {
  await open(page, { serverMaxParallelOkWithoutValue: true });
  const a = row(page, "srv-a");
  await a.getByTestId("server-max-parallel-input").fill("4");
  await a.getByTestId("server-max-parallel-save").click();
  await expect(a.getByTestId("server-max-parallel-row-error")).toContainText("server の答えに値が無い");
  await expect(a.getByTestId("server-max-parallel-current")).toHaveText("?");
});

test("the refresh button reads the section again (the same center url)", async ({ page }) => {
  const sec = await open(page);
  await expect(sec.getByTestId("server-max-parallel-row")).toHaveCount(4);
  const reads = () => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.serverMaxParallelReads);
  const before = await reads();
  await mock(page, (m) => { (m.serverMaxParallel[1] as { maxParallel: unknown }).maxParallel = { setting: 11, default: 6, effective: 11 }; });
  await page.getByTestId("center-refresh").click();
  await expect(row(page, "srv-b").getByTestId("server-max-parallel-current")).toHaveText("11");
  expect(await reads()).toBeGreaterThan(before);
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

for (const width of [1280, 480]) {
  test(`shots at ${width}px: rows (default, set, not connected, older, a row error) and the section in the dialog`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const sec = await open(page, { serverMaxParallel: [...structuredClone(SERVERS), { name: "a-very-long-server-name-that-does-not-fit-in-the-row.example.internal", connected: true, supported: true, version: "0.1.80", maxParallel: { setting: 12, default: 6, effective: 12 } }] });
    const a = row(page, "srv-a");
    await a.getByTestId("server-max-parallel-input").fill("40");
    await a.getByTestId("server-max-parallel-save").click();
    await expect(a.getByTestId("server-max-parallel-row-error")).toBeVisible();
    // Every row: narrow = the head (name, value) above the controls; wide = the same line.
    const rows = sec.getByTestId("server-max-parallel-row");
    const n = await rows.count();
    expect(n).toBe(5);
    for (let i = 0; i < n; i++) {
      const head = await rows.nth(i).getByTestId("server-max-parallel-head").boundingBox();
      const controls = await rows.nth(i).getByTestId("server-max-parallel-controls").boundingBox();
      if (!head || !controls) throw new Error(`row ${i}: no box`);
      if (width === 480) expect(head.y, `row ${i}`).toBeLessThan(controls.y);
      else expect(Math.abs(head.y + head.height / 2 - (controls.y + controls.height / 2)), `row ${i}`).toBeLessThan(4);
    }
    await sec.scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot(`server-max-parallel-${width}.png`) });
    await sec.screenshot({ path: shot(`server-max-parallel-section-${width}.png`) });
  });
}
