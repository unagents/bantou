import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

type M = {
  centerUpdate: Record<string, unknown>;
  centerUpdateUnsupported: boolean;
  centerUpdateCheckResult: Record<string, unknown>;
  centerUpdateStartRefusal: string | null;
  centerUpdateStartResult: Record<string, unknown>;
  centerUpdateCalls: string[];
  centerUpdateReadDelayMs: number;
  centerUpdateStartArgs: { version: string; host: string; acknowledgedSessions: string[] }[];
  centerReachable: boolean;
  center: { enabled: boolean; server?: { host: string; port?: number; token?: string } };
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);

const calls = (page: Page) => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.centerUpdateCalls);

const available = { state: "available", latestVersion: "0.1.79", checkedAt: "2026-12-01T00:00:00.000Z" };

async function open(page: Page, patch: Record<string, unknown> = {}) {
  await page.goto("/");
  await mock(page, (m, p) => { m.center.enabled = true; Object.assign(m.centerUpdate, p); }, patch);
  // The server icon: opens the dialog without a check (the header's 「center を更新」 also checks).
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-update")).toBeVisible();
}

test("「center を更新」 checks once: a newer version shows 「x.y.z に更新」", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.centerUpdateCheckResult = { ...a, available: true }; }, available);
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update-start")).toHaveText("0.1.79 に更新");
  await expect(page.getByTestId("center-update-check")).toBeEnabled();
  await page.waitForTimeout(500);
  expect((await calls(page)).filter((c) => c === "CheckCenterUpdate")).toHaveLength(1);
});

test("the server icon opens the dialog without a check", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.centerUpdateCheckResult = { ...a, available: true }; }, available);
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-update-latest")).toContainText("未確認");
  await expect(page.getByTestId("center-update-start")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await calls(page)).not.toContain("CheckCenterUpdate");
});

test("the first screen shows 「center を更新」 in the header without opening a menu", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => { m.center.enabled = true; });
  const button = page.getByTestId("open-center-update");
  await expect(button).toBeVisible();
  await expect(button).toHaveText("center を更新");
  await page.screenshot({ path: `${SHOT_DIR}/desktop-center-update-button.png` });
  await button.click();
  await expect(page.getByTestId("center-update")).toBeVisible();
  await expect(page.getByTestId("center-update-current")).toContainText("0.1.78");
});

test("a center on another host: the button and the confirm name the host", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => { m.center.enabled = false; m.center.server = { host: "10.0.0.5", token: "t" }; m.centerUpdate.host = "studio-mac"; });
  // The header reads the connection again when the dialog closes (the settings may have pointed it elsewhere).
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update")).toBeVisible();
  await page.keyboard.press("Escape");
  // The name the center answers (the same as the update section shows), not the url's hostname.
  await expect(page.getByTestId("open-center-update")).toHaveText("center を更新（studio-mac）");
  await mock(page, (m, p) => { Object.assign(m.centerUpdate, p); }, available);
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update-host")).toHaveText("studio-mac");
  await page.getByTestId("center-update-start").click();
  await expect(page.getByTestId("center-update-confirm-host")).toHaveText("studio-mac");
  await page.getByTestId("center-update-go").click();
  await expect(page.getByTestId("center-update-step")).toBeVisible();
  expect((await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.centerUpdateStartArgs))[0]?.host).toBe("studio-mac");
});

const LONG_HOST = "build-server-in-the-back-room-with-a-very-long-name.example.internal";

for (const width of [800, 1000]) {
  for (const remote of [false, true]) {
    test(`width ${width}, ${remote ? "a long host name" : "own center"}: the header wraps and fits, every word is shown, 設定 is on screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/");
      await mock(page, (m, h) => {
        if (h) { m.center.enabled = false; m.center.server = { host: "10.0.0.5", token: "t" }; m.centerUpdate.host = h; } else m.center.enabled = true;
      }, remote ? LONG_HOST : "");
      // The connection is read again when a dialog closes.
      await page.getByTestId("open-settings").click();
      await page.keyboard.press("Escape");
      const button = page.getByTestId("open-center-update");
      if (remote) await expect(button).toHaveAttribute("data-host", LONG_HOST);
      else await expect(button).toHaveAttribute("data-host", "");
      await expect(page.getByTestId("open-center-update-label")).toBeVisible();
      await expect(page.getByTestId("open-center-update-label")).toHaveText("center を更新");
      // The words stay at every width (an icon alone was not found): the header wraps instead.
      await expect(page.getByTestId("open-add-session")).toHaveText("セッション追加");
      await expect(page.getByTestId("updater-control")).toHaveText("アップデートを確認");
      await expect(page.getByTestId("messenger-status")).toHaveText("messenger");
      const headerEl = page.locator("header").filter({ has: page.getByTestId("open-settings") });
      const header = await headerEl.evaluate((h) => ({ scroll: h.scrollWidth, client: h.clientWidth }));
      expect(header.scroll).toBeLessThanOrEqual(header.client);
      // Nothing in the header sticks out of it (sideways or below).
      const out = await headerEl.evaluate((h) => {
        const r = h.getBoundingClientRect();
        return [...h.querySelectorAll("button, a, span, h1")]
          .filter((e) => (e as HTMLElement).offsetParent !== null)
          .map((e) => ({ e, b: e.getBoundingClientRect() }))
          .filter(({ b }) => b.width > 0 && (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5))
          .map(({ e }) => e.outerHTML.slice(0, 80));
      });
      expect(out).toEqual([]);
      // The area below starts under the header (a taller header does not cover it).
      const headerBox = await headerEl.boundingBox();
      const row = await page.getByTestId("pane-row").boundingBox();
      expect(row!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 0.5);
      const settings = await page.getByTestId("open-settings").boundingBox();
      expect(settings).not.toBeNull();
      expect(settings!.x + settings!.width).toBeLessThanOrEqual(width);
      const label = await page.getByTestId("open-center-update-label").boundingBox();
      expect(label!.x + label!.width).toBeLessThanOrEqual(width);
      // The words stay inside the button (not under the next one).
      const box = await button.boundingBox();
      expect(label!.x + label!.width).toBeLessThanOrEqual(box!.x + box!.width);
      const approvals = await page.getByTestId("open-approvals").boundingBox();
      if (Math.abs(approvals!.y - box!.y) < box!.height / 2) {
        // On the same line, the end of the words (the host's 「）」) keeps a gap before 承認.
        const end = await button.evaluate((el) => {
          const spans = [...el.querySelectorAll("span")].map((s) => s.getBoundingClientRect().right);
          return Math.max(...spans);
        });
        expect(end).toBeLessThanOrEqual(box!.x + box!.width);
        expect(approvals!.x - end).toBeGreaterThanOrEqual(12);
      }
      await page.screenshot({ path: `${SHOT_DIR}/desktop-center-update-${width}-${remote ? "remote" : "own"}.png` });
    });
  }
}

test("another host: the button names the host the update section shows", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => { m.center.enabled = false; m.center.server = { host: "10.0.0.7", token: "t" }; m.centerUpdate.host = "studio-mac"; });
  await page.getByTestId("open-settings").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("open-center-update-host")).toHaveText("studio-mac");
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update-host")).toHaveText("studio-mac");
});

test("another host to another host not yet connected: the old name goes, the url's hostname until the new center answers; own center: no host", async ({ page }) => {
  const button = page.getByTestId("open-center-update");
  const reread = async () => {
    await page.getByTestId("open-settings").click();
    await page.keyboard.press("Escape");
  };
  const tip = async () => {
    await page.mouse.move(0, 0);
    await button.hover();
    const t = page.getByText(/center の版を確かめて更新する$/).first();
    await expect(t).toBeVisible();
    return t;
  };
  await page.goto("/");
  await mock(page, (m) => { m.center.enabled = false; m.center.server = { host: "10.0.0.5", token: "t" }; m.centerUpdate.host = "studio-mac"; });
  await reread();
  await expect(button).toHaveText("center を更新（studio-mac）");
  // Host B, not connected yet.
  await mock(page, (m) => { m.center.server = { host: "10.0.0.9", token: "t" }; m.centerReachable = false; m.centerUpdate.host = "b-mac"; });
  await reread();
  await expect(button).toHaveText("center を更新（10.0.0.9）");
  await expect(button).toHaveAttribute("data-host", "10.0.0.9");
  const t1 = await tip();
  await expect(t1).toContainText("10.0.0.9 の center");
  await expect(t1).not.toContainText("studio-mac");
  // B comes up: the name B answers.
  await mock(page, (m) => { m.centerReachable = true; });
  await reread();
  await expect(button).toHaveText("center を更新（b-mac）");
  await expect(await tip()).toContainText("b-mac（10.0.0.9） の center");
  // Back to the own center: no host.
  await mock(page, (m) => { m.center.enabled = true; });
  await reread();
  await expect(button).toHaveAttribute("data-host", "");
  await expect(button).toHaveText("center を更新");
});

test("「center を更新」 checks once even when the connection changes to another url while the section reads", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = false; m.center.server = { host: "10.0.0.5", token: "t" }; m.centerUpdateCheckResult = { ...a, available: true }; }, available);
  await mock(page, (m) => { m.centerUpdateReadDelayMs = 1500; });
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update")).toBeVisible();
  // While the first section still reads, the dialog finds another url and makes a new section.
  await mock(page, (m) => { m.center.server = { host: "10.0.0.6", token: "t" }; });
  await page.getByTestId("center-refresh").click();
  await expect(page.getByTestId("center-update-start")).toHaveText("0.1.79 に更新", { timeout: 8000 });
  await page.waitForTimeout(2500);
  expect((await calls(page)).filter((c) => c === "CheckCenterUpdate")).toHaveLength(1);
});

for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "::1"]) {
  test(`this Mac's center by loopback (${host}): no host on the button`, async ({ page }) => {
    await page.goto("/");
    await mock(page, (m, h) => { m.center.enabled = false; m.center.server = { host: h.includes(":") ? `[${h}]` : h, token: "t" }; m.centerUpdate.host = "my-mac"; }, host);
    await page.getByTestId("open-settings").click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await expect(page.getByTestId("open-center-update")).toHaveAttribute("data-host", "");
    await expect(page.getByTestId("open-center-update")).toHaveText("center を更新");
  });
}

test("「center を更新」 checks once even when the dialog is opened again from the icon afterwards it does not", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.centerUpdateCheckResult = { ...a, available: true }; }, available);
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update-start")).toHaveText("0.1.79 に更新");
  await page.waitForTimeout(500);
  expect((await calls(page)).filter((c) => c === "CheckCenterUpdate")).toHaveLength(1);
  await page.keyboard.press("Escape");
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-update")).toBeVisible();
  await page.waitForTimeout(500);
  expect((await calls(page)).filter((c) => c === "CheckCenterUpdate")).toHaveLength(1);
});

test("before a check: host, version, 未確認; opening does not call check", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("center-update-host")).toHaveText("mock-host");
  await expect(page.getByTestId("center-update-current")).toContainText("0.1.78");
  await expect(page.getByTestId("center-update-latest")).toContainText("未確認");
  await expect(page.getByTestId("center-update-start")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await calls(page)).toEqual(["CenterUpdate"]);
});

test("check → latest (no update button)", async ({ page }) => {
  await open(page);
  await mock(page, (m) => { m.centerUpdateCheckResult = { latestVersion: "0.1.78", checkedAt: "2026-12-01T00:00:00.000Z", state: "idle" }; });
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-latest")).toContainText("0.1.78");
  await expect(page.getByTestId("center-update-latest")).not.toContainText("未確認");
  await expect(page.getByTestId("center-update-start")).toHaveCount(0);
  expect(await calls(page)).toContain("CheckCenterUpdate");
});

test("check → a new version: the update button names it", async ({ page }) => {
  await open(page);
  await mock(page, (m, p) => { m.centerUpdateCheckResult = p; }, available);
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-start")).toHaveText("0.1.79 に更新");
  await expect(page.getByTestId("center-update-start")).toBeEnabled();
});

test("confirm without working sessions: no checkbox, 更新する is enabled, cancel closes", async ({ page }) => {
  await open(page, available);
  await page.getByTestId("center-update-start").click();
  await expect(page.getByTestId("center-update-confirm-host")).toHaveText("mock-host");
  await expect(page.getByTestId("center-update-confirm-versions")).toHaveText("0.1.78 → 0.1.79");
  await expect(page.getByTestId("center-update-confirm")).toContainText("全 session が止まって戻ります（約 40 秒）");
  await expect(page.getByTestId("center-update-ack")).toHaveCount(0);
  await expect(page.getByTestId("center-update-go")).toBeEnabled();
  await page.getByTestId("center-update-cancel").click();
  await expect(page.getByTestId("center-update-confirm")).toHaveCount(0);
});

test("confirm with working sessions: re-read on open, needs the checkbox", async ({ page }) => {
  await open(page, available);
  await mock(page, (m) => { m.centerUpdate.workingSessions = [{ name: "alpha", state: "working" }, { name: "beta", state: "needs_input" }, { name: "gamma", state: "unknown" }, { name: "delta", state: "remote" }]; });
  await page.getByTestId("center-update-start").click();
  const rows = page.getByTestId("center-update-working-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveText("alpha: 作業中");
  await expect(rows.nth(1)).toHaveText("beta: 入力待ち");
  await expect(rows.nth(2)).toHaveText("gamma: 状態不明");
  await expect(rows.nth(3)).toHaveText("delta: remote の指示が未完了");
  await expect(page.getByTestId("center-update-go")).toBeDisabled();
  await page.getByTestId("center-update-ack").click();
  await expect(page.getByTestId("center-update-go")).toBeEnabled();
});

const working = [{ name: "alpha", state: "working" }, { name: "beta", state: "needs_input" }];

test("the confirm: 更新する cannot be pressed until the list was read again", async ({ page }) => {
  await open(page, available);
  await mock(page, (m) => { m.centerUpdateReadDelayMs = 1200; });
  await page.getByTestId("center-update-start").click();
  await expect(page.getByTestId("center-update-confirm")).toBeVisible();
  await expect(page.getByTestId("center-update-go")).toBeDisabled();
  await expect(page.getByTestId("center-update-go")).toBeEnabled({ timeout: 4000 });
});

test("the checkbox is cleared when the list, the version or the host changes", async ({ page }) => {
  await open(page, { ...available, workingSessions: working });
  await page.getByTestId("center-update-start").click();
  const tick = async () => { await page.getByTestId("center-update-ack").click(); await expect(page.getByTestId("center-update-go")).toBeEnabled(); };
  await tick();
  await mock(page, (m) => { m.centerUpdate.workingSessions = [...(m.centerUpdate.workingSessions as unknown[]), { name: "gamma", state: "working" }]; });
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-working-row")).toHaveCount(3);
  await expect(page.getByTestId("center-update-go")).toBeDisabled();
  await tick();
  await mock(page, (m) => { m.centerUpdateCheckResult = { latestVersion: "0.1.80" }; });
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-confirm-versions")).toHaveText("0.1.78 → 0.1.80");
  await expect(page.getByTestId("center-update-go")).toBeDisabled();
});

test("the center behind the connection changed (another host): the confirm closes", async ({ page }) => {
  await open(page, available);
  await page.getByTestId("center-update-start").click();
  await expect(page.getByTestId("center-update-confirm")).toBeVisible();
  await mock(page, (m) => { m.centerUpdate.host = "other-host"; });
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-confirm")).toHaveCount(0);
  await expect(page.getByTestId("center-update-notice")).toContainText("つないでいる center が替わりました");
  expect((await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.centerUpdateStartArgs))).toEqual([]);
});

test("the confirm sends the host and the names it showed", async ({ page }) => {
  await open(page, { ...available, workingSessions: working });
  await page.getByTestId("center-update-start").click();
  await page.getByTestId("center-update-ack").click();
  await page.getByTestId("center-update-go").click();
  await expect(page.getByTestId("center-update-step")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.centerUpdateStartArgs)).toEqual([{ version: "0.1.79", host: "mock-host", acknowledgedSessions: ["alpha", "beta"] }]);
});

test("a session started working after the confirm opened: refused, and the confirm is shown again with the new list", async ({ page }) => {
  await open(page, { ...available, workingSessions: working });
  await page.getByTestId("center-update-start").click();
  await page.getByTestId("center-update-ack").click();
  await mock(page, (m) => { m.centerUpdate.workingSessions = [...(m.centerUpdate.workingSessions as unknown[]), { name: "gamma", state: "working" }]; });
  await page.getByTestId("center-update-go").click();
  await expect(page.getByTestId("center-update-refused")).toContainText("gamma");
  await expect(page.getByTestId("center-update-working-row")).toHaveCount(3);
  await expect(page.getByTestId("center-update-go")).toBeDisabled();
  await page.getByTestId("center-update-ack").click();
  await page.getByTestId("center-update-go").click();
  await expect(page.getByTestId("center-update-step")).toBeVisible();
});

test("a failure result with its time, and the update button beside it when a newer version is known", async ({ page }) => {
  const t = new Date(2026, 11, 8, 3, 10).toISOString();
  await open(page, { state: "failed", step: "rolled_back", message: "検査で落ちた", resultAt: t, available: true, latestVersion: "0.1.79", checkedAt: "2026-12-01T00:00:00.000Z" });
  await expect(page.getByTestId("center-update-outcome")).toContainText("12/8 3:10 に更新に失敗し、前の版に戻りました");
  await expect(page.getByTestId("center-update-start")).toHaveText("0.1.79 に更新");
  await expect(page.getByTestId("center-update-start")).toBeEnabled();
});

test("a success result with its time", async ({ page }) => {
  await open(page, { state: "succeeded", step: "succeeded", currentVersion: "0.1.79", resultAt: new Date(2026, 11, 8, 3, 10).toISOString() });
  await expect(page.getByTestId("center-update-outcome")).toHaveText("12/8 3:10 に0.1.79 に更新しました");
});

test("an update that stopped midway (the center says failed with the stage)", async ({ page }) => {
  await open(page, { state: "failed", step: "stopping", message: "更新が途中で止まりました（段階: stopping）", resultAt: "2026-12-07T00:04:30.000Z" });
  await expect(page.getByTestId("center-update-reason")).toHaveText("更新が途中で止まりました（段階: stopping）");
  await expect(page.getByTestId("center-update-check")).toBeEnabled();
});

test("a refusal shows its reason and stays in the confirm", async ({ page }) => {
  await open(page, available);
  await mock(page, (m) => { m.centerUpdateStartRefusal = "別の更新が進んでいる"; });
  await page.getByTestId("center-update-start").click();
  await page.getByTestId("center-update-go").click();
  await expect(page.getByTestId("center-update-refused")).toContainText("別の更新が進んでいる");
  await expect(page.getByTestId("center-update-confirm")).toBeVisible();
});

test("updating: the step in Japanese; the connection drops and comes back with the result; reopen keeps going", async ({ page }) => {
  await open(page, available);
  await page.getByTestId("center-update-start").click();
  await page.getByTestId("center-update-go").click();
  expect(await calls(page)).toContain("StartCenterUpdate:0.1.79");
  await expect(page.getByTestId("center-update-step")).toHaveText("取得中");
  await mock(page, (m) => { m.centerUpdate.step = "stopping"; });
  await expect(page.getByTestId("center-update-step")).toHaveText("center を停止中", { timeout: 6000 });

  // the center goes down: not an error
  await mock(page, (m) => { m.centerReachable = false; });
  await expect(page.getByTestId("center-update-waiting")).toHaveText("center の再起動を待っています", { timeout: 8000 });
  await expect(page.getByTestId("center-update-error")).toHaveCount(0);
  await expect(page.getByTestId("center-update-waited-long")).toHaveCount(0);

  // closing and opening the dialog while it is down still shows the wait
  await page.keyboard.press("Escape");
  await mock(page, (m) => { m.centerReachable = true; m.centerUpdate.step = "verifying"; });
  await page.getByTestId("open-center-update").click();
  await expect(page.getByTestId("center-update-step")).toHaveText("確認中");

  await mock(page, (m) => { Object.assign(m.centerUpdate, { state: "succeeded", step: "succeeded", currentVersion: "0.1.79" }); });
  await expect(page.getByTestId("center-update-outcome")).toContainText("0.1.79 に更新しました", { timeout: 6000 });
});

test("the connection really drops while updating: the dialog says disconnected but keeps the section, waits, and shows the result when it is back", async ({ page }) => {
  await open(page, { state: "updating", step: "stopping" });
  await expect(page.getByTestId("center-conn-state")).toHaveText("connected");
  await mock(page, (m) => { m.centerReachable = false; });
  await expect(page.getByTestId("center-conn-state")).toHaveText("disconnected", { timeout: 8000 });
  await expect(page.getByTestId("center-update")).toBeVisible();
  await expect(page.getByTestId("center-update-waiting")).toHaveText("center の再起動を待っています");
  await expect(page.getByTestId("center-update-check")).toHaveCount(0);
  await mock(page, (m) => { m.centerReachable = true; Object.assign(m.centerUpdate, { state: "succeeded", step: "succeeded", currentVersion: "0.1.79", resultAt: "2026-12-07T00:04:30.000Z" }); });
  await expect(page.getByTestId("center-update-outcome")).toContainText("0.1.79 に更新しました", { timeout: 8000 });
  await expect(page.getByTestId("center-conn-state")).toHaveText("connected");
  await expect(page.getByTestId("center-update")).toBeVisible();
});

test("not updating: a drop of the connection removes the section as before", async ({ page }) => {
  await open(page, available);
  await mock(page, (m) => { m.centerReachable = false; });
  await page.getByTestId("center-refresh").click();
  await expect(page.getByTestId("center-conn-state")).toHaveText("disconnected");
  await expect(page.getByTestId("center-update")).toHaveCount(0);
});

test("the wait over 3 minutes adds the pointer to the host's menu bar and keeps waiting", async ({ page }) => {
  await page.clock.install();
  await open(page, { state: "updating", step: "stopping" });
  await mock(page, (m) => { m.centerReachable = false; });
  await page.clock.fastForward(3000);
  await expect(page.getByTestId("center-update-waiting")).toBeVisible();
  await expect(page.getByTestId("center-update-waited-long")).toHaveCount(0);
  await page.clock.fastForward(181_000);
  await expect(page.getByTestId("center-update-waited-long")).toContainText("center の host の menu bar で結果を確かめてください");
  await expect(page.getByTestId("center-update-waiting")).toBeVisible();
});

for (const [step, kind, text] of [
  ["failed", "failed", "動いたまま"],
  ["rolled_back", "rolled_back", "前の版に戻りました"],
  ["rollback_failed", "rollback_failed", "戻せませんでした"],
] as const) {
  test(`failure result: ${step}`, async ({ page }) => {
    await open(page, { state: "failed", step, message: "検査で落ちた" });
    await expect(page.getByTestId("center-update-outcome")).toHaveAttribute("data-outcome", kind);
    await expect(page.getByTestId("center-update-outcome")).toContainText(text);
    await expect(page.getByTestId("center-update-reason")).toHaveText("検査で落ちた");
  });
}

test("canUpdate=false: buttons disabled and the reason shown", async ({ page }) => {
  await open(page, { ...available, canUpdate: false, canUpdateReason: "launchd の管理下に無い" });
  await expect(page.getByTestId("center-update-cannot")).toHaveText("launchd の管理下に無い");
  await expect(page.getByTestId("center-update-check")).toBeDisabled();
  await expect(page.getByTestId("center-update-start")).toBeDisabled();
});

test.describe("an older center", () => {
  test.use({ seed: boardSeed });
  test("says it cannot update from here; sessions and the dialog keep working", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => { m.center.enabled = true; m.centerUpdateUnsupported = true; });
    await expect(page.locator('[data-testid=side-row]').first()).toBeVisible();
    await page.getByTestId("open-center-update").click();
    await expect(page.getByTestId("center-update-unsupported")).toHaveText("この版の center は画面から更新できません");
    await expect(page.getByTestId("center-update-check")).toHaveCount(0);
    await expect(page.getByTestId("center-rc")).toHaveCount(2);
    await expect(page.getByTestId("center-server-row")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid=side-row]').first()).toBeVisible();
  });

  test("the terminal of a session keeps working: keystrokes reach the center and its output is shown", async ({ page }) => {
    type T = { centerUpdateUnsupported: boolean; center: { enabled: boolean }; outputStarts: { session: string }[]; inputs: { session: string; data: string }[]; sessionOutput: (s: string, id: number, t: string) => void };
    const tm = <R>(fn: (m: T) => R) => page.evaluate((src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: T }).__BANTOU_MOCK__), fn.toString()) as Promise<R>;
    await page.goto("/");
    await mock(page, (m) => { m.center.enabled = true; m.centerUpdateUnsupported = true; });
    await page.getByTestId("open-center-update").click();
    await expect(page.getByTestId("center-update-unsupported")).toHaveText("この版の center は画面から更新できません");
    await page.keyboard.press("Escape");

    await pickSession(page, "careery");
    await expect.poll(() => tm((m) => m.outputStarts.at(-1)?.session)).toBe("careery");
    await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: T }).__BANTOU_MOCK__.sessionOutput("careery", 1, "old-center-ready\r\n$ "));
    await expect(page.getByTestId("terminal")).toContainText("old-center-ready");

    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("ls -l");
    await page.keyboard.press("Enter");
    await expect.poll(() => tm((m) => m.inputs.map((i) => atob(i.data)).join(""))).toBe("ls -l\r");
    expect((await tm((m) => m.inputs)).every((i) => i.session === "careery")).toBe(true);
  });
});
