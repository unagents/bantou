import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

type Mock = {
  center: { enabled: boolean; remote?: { url: string; token?: string }; server?: { host: string; port?: number; token?: string } };
  centerReachable: boolean;
  centerSessions: Record<string, unknown>[];
  centerSessionCreateError: string | null;
  centerSessionCreateDelayMs: number;
  calls: { cmd: string }[];
  centerDrop: (name: string) => void;
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  centerRunning: () => void;
  subscribed: (op: string) => boolean;
  osWake: () => void;
  osNetworkChanged: () => void;
};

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

const refreshCount = (page: Page) =>
  withMock(page, (m) => m.calls.filter((c) => c.cmd === "refresh_sessions").length);
/** Any click in the window re-reads the center first. */
const act = (page: Page) => page.locator("header h1").click();

/** Put a session on the center that bantou has not added. */
const centerHas = (page: Page, name: string) =>
  withMock(
    page,
    (m, n) => {
      m.centerSessions.push({
        name: n,
        path: "/x",
        state: "connected",
        pid: 1,
        sessionUrl: `https://claude.ai/code/${n}`,
        startedAt: null,
        source: "session",
      });
    },
    name,
  );

test.describe("center on", () => {
  test.use({ seed: boardSeed });

  test("the side menu is the center's list: a session made elsewhere shows up, one that left disappears", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await expect(sideRow(page, "webtool")).toHaveCount(0);
    // made on the center by someone else (another desktop, MCP)
    await centerHas(page, "webtool");
    await act(page);
    await expect(sideRow(page, "webtool")).toBeVisible();
    await pickSession(page, "webtool");
    await page.screenshot({ path: resolve(SHOT_DIR, "session-added.png"), fullPage: true });
    // gone from the center: gone from the menu (no "lost" row), the others stay
    await withMock(page, (m) => m.centerDrop("careery"));
    await act(page);
    await expect(sideRow(page, "careery")).toHaveCount(0);
    await expect(sideRow(page, "stroke-board")).toBeVisible();
    await expect(page.getByTestId("side-unreachable")).toHaveCount(0);
    // the center takes it back
    await centerHas(page, "careery");
    await act(page);
    await expect(sideRow(page, "careery")).toBeVisible();
  });

  test("a name is created on the center and listed", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    // create only: the center's list is not offered for picking
    await expect(dlg.getByTestId("add-row")).toHaveCount(0);
    await expect(dlg.getByTestId("add-submit")).toHaveCount(0);
    await dlg.getByTestId("add-name").fill("pm-main_1");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    await pickSession(page, "pm-main_1");
    expect(await withMock(page, (m) => m.centerSessions.some((s) => s.name === "pm-main_1"))).toBe(true);
  });

  test("a slow create is sent once: Enter / click again while it runs sends nothing and shows no 'already used' error", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.centerSessionCreateDelayMs = 1500;
    });
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    const name = dlg.getByTestId("add-name");
    await name.fill("pm-slow");
    // two Enters before any list update arrives (key repeat / double press)
    await name.evaluate((el) => {
      for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect(page.getByTestId("side-row").filter({ hasText: "pm-slow" })).toHaveCount(1);
    await name.press("Enter");
    await dlg.getByTestId("add-create").click({ force: true });
    await expect(dlg).toBeHidden();
    expect(await withMock(page, (m) => m.calls.filter((c) => c.cmd === "create_session").length)).toBe(1);
    await expect(page.getByTestId("add-action-error")).toHaveCount(0);
  });

  test("the name does not turn into 'already used' while its own create runs", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.centerSessionCreateDelayMs = 1500;
    });
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await dlg.getByTestId("add-name").fill("pm-slow2");
    await dlg.getByTestId("add-create").click();
    await expect(page.getByTestId("side-row").filter({ hasText: "pm-slow2" })).toHaveCount(1);
    await expect(dlg).not.toContainText("既に使われている名前");
    await expect(dlg).toBeHidden();
  });

  test("a name already used or invalid cannot be created", async ({ page }) => {
    await page.goto("/");
    await centerHas(page, "center-only");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    // listed by the center (made here or elsewhere)
    for (const taken of ["careery", "center-only"]) {
      await dlg.getByTestId("add-name").fill(taken);
      await expect(dlg).toContainText("既に使われている名前");
      await expect(dlg.getByTestId("add-create")).toBeDisabled();
    }
    for (const bad of ["pm a", "pm.a", "ピーエム", "a/b"]) {
      await dlg.getByTestId("add-name").fill(bad);
      await expect(dlg).toContainText("英数字と _ - のみ");
      await expect(dlg.getByTestId("add-create")).toBeDisabled();
    }
    await dlg.getByTestId("add-name").fill("");
    await expect(dlg.getByTestId("add-create")).toBeDisabled();
  });

  test("a failure of the center on create is shown and nothing is listed", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.centerSessionCreateError = "claude が見つからない";
    });
    await page.getByTestId("open-add-session").click();
    await page.getByTestId("add-name").fill("pm-x");
    await page.getByTestId("add-create").click();
    await expect(page.getByTestId("add-action-error")).toContainText("claude が見つからない");
    await expect(page.getByTestId("add-dialog")).toBeVisible();
    await expect(sideRow(page, "pm-x")).toHaveCount(0);
  });

  test("when the center cannot be asked, the last list stays with 'つながらない' (no 'ロスト')", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await expect(page.getByTestId("side-unreachable")).toHaveCount(0);
    await withMock(page, (m) => {
      m.centerReachable = false;
    });
    await act(page);
    await expect(page.getByTestId("side-unreachable")).toHaveText("つながらない");
    await expect(page.getByTestId("session-bar").getByTestId("session-unreachable")).toHaveCount(1);
    await expect(page.getByTestId("side-lost")).toHaveCount(0);
    // the rows (last list) stay
    for (const n of ["agent-messenger", "careery", "stroke-board"]) await expect(sideRow(page, n)).toBeVisible();
    // answered again: back to normal
    await withMock(page, (m) => {
      m.centerReachable = true;
    });
    await act(page);
    await expect(page.getByTestId("side-unreachable")).toHaveCount(0);
    await expect(page.getByTestId("session-bar").getByTestId("session-unreachable")).toHaveCount(0);
  });

  test("the center does not answer at start and answers a bit later: the list appears without any action", async ({ page }) => {
    // before the app starts reading (init scripts run after the mock is installed)
    await page.addInitScript(() => {
      const m = (window as unknown as { __BANTOU_MOCK__: Mock & { sessionCache: unknown } }).__BANTOU_MOCK__;
      m.centerReachable = false;
      // the Rust cache is empty at start
      m.sessionCache = { sessions: [], reachable: true, reason: null, rev: 0 };
    });
    await page.goto("/");
    await expect(page.getByTestId("side-unreachable")).toHaveText("つながらない");
    await expect(sideRow(page, "careery")).toHaveCount(0);
    await withMock(page, (m) => {
      m.centerReachable = true;
    });
    // no click, no key: the start-up retry (every 2 s) picks it up
    await expect(sideRow(page, "careery")).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId("side-unreachable")).toHaveCount(0);
    // the center's change stream opens again by itself, and every open of it reads the list once (a trigger of its own).
    // When that read is the one that showed the list, the start-up retry still has its last tick to come (within 2 s).
    await expect.poll(() => withMock(page, (m) => m.subscribed("SessionsChanged")), { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(2300);
    // answered: the retry stops (no more reads without a trigger)
    const n = await refreshCount(page);
    await page.waitForTimeout(2600);
    expect(await refreshCount(page)).toBe(n);
  });

  test("the sidecar center started: the list is read at once", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    const before = await refreshCount(page);
    await withMock(page, (m) => m.centerRunning());
    await expect.poll(() => refreshCount(page)).toBeGreaterThan(before);
  });

  test("unreachable, then answered without a session: it is gone (not 'ロスト')", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await withMock(page, (m) => {
      m.centerReachable = false;
      m.centerDrop("careery");
    });
    await act(page);
    await expect(page.getByTestId("side-unreachable")).toBeVisible();
    await expect(sideRow(page, "careery")).toBeVisible();
    await withMock(page, (m) => {
      m.centerReachable = true;
    });
    await act(page);
    await expect(sideRow(page, "careery")).toHaveCount(0);
    await expect(page.getByTestId("side-unreachable")).toHaveCount(0);
    await expect(sideRow(page, "stroke-board")).toBeVisible();
  });

  test("the list is read again before every action in the window", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    const before = await refreshCount(page);
    await act(page);
    await expect.poll(() => refreshCount(page)).toBeGreaterThan(before);
    const mid = await refreshCount(page);
    await page.keyboard.press("Shift");
    await expect.poll(() => refreshCount(page)).toBeGreaterThan(mid);
    // a button press reads it too
    const last = await refreshCount(page);
    await sideRow(page, "stroke-board").click();
    await expect.poll(() => refreshCount(page)).toBeGreaterThan(last);
  });

  test("a center-sessions-changed event (center GET /events) reads the list again at once", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await centerHas(page, "made-elsewhere");
    await page.waitForTimeout(500);
    const before = await refreshCount(page);
    await withMock(page, (m) => m.centerSessionsChanged("created", "made-elsewhere"));
    // no user action: the event alone makes the list read again
    await expect.poll(() => refreshCount(page)).toBeGreaterThan(before);
  });

  test("wake from sleep and a network change read the list again", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await withMock(page, (m) => m.centerDrop("careery"));
    const before = await refreshCount(page);
    await withMock(page, (m) => m.osWake());
    await expect(sideRow(page, "careery")).toHaveCount(0);
    expect(await refreshCount(page)).toBeGreaterThan(before);

    // a burst of network events is read once, after it settles
    await centerHas(page, "careery");
    const mid = await refreshCount(page);
    await withMock(page, (m) => {
      m.osNetworkChanged();
      m.osNetworkChanged();
      m.osNetworkChanged();
    });
    await expect(sideRow(page, "careery")).toBeVisible();
    expect((await refreshCount(page)) - mid).toBe(1);
  });

  test("closing the settings dialog reads the list again (the target may have changed)", async ({ page }) => {
    await page.goto("/");
    await pickSession(page, "careery");
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    // the new target answers without careery
    await withMock(page, (m) => m.centerDrop("careery"));
    const before = await refreshCount(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await expect(sideRow(page, "careery")).toHaveCount(0);
    expect(await refreshCount(page)).toBeGreaterThan(before);
  });
});

test.describe("no center of our own", () => {
  test("the button is disabled with the reason while the center is off and has no remote", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("open-add-session")).toBeDisabled();
    await expect(page.getByTestId("add-disabled-reason")).toContainText("接続先の center が無い");
    await withMock(page, (m) => {
      m.center.enabled = false;
      m.center.remote = { url: "http://mac200:7910", token: "tok-remote-0123456789" };
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await expect(page.getByTestId("open-add-session")).toBeEnabled();
    await expect(page.getByTestId("add-disabled-reason")).toHaveCount(0);
  });

  test("a server center alone (center off, no remote) enables the button and opens the dialog", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("open-add-session")).toBeDisabled();
    await withMock(page, (m) => {
      m.center.enabled = false;
      delete m.center.remote;
      m.center.server = { host: "192.0.2.10" };
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await expect(page.getByTestId("open-add-session")).toBeEnabled();
    await expect(page.getByTestId("add-disabled-reason")).toHaveCount(0);
    await page.getByTestId("open-add-session").click();
    await expect(page.getByTestId("add-name")).toBeVisible();
  });

  test("with no target at all the reason is shown in full (not cut off)", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("open-add-session")).toBeDisabled();
    const reason = page.getByTestId("add-disabled-reason");
    await expect(reason).toHaveText("接続先の center が無い（「接続」でこの PC の center を有効にするか、server の center を設定する）");
    // Wrapped, not truncated: the box holds all of its text.
    const clipped = await reason.evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
    expect(clipped).toBe(false);
    await expect(page.getByTestId("open-settings")).toBeVisible();
  });

  test("the dialog shows the failure when the center does not answer, and goes on once it does", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.center.enabled = true;
      m.centerReachable = false;
    });
    await page.getByTestId("open-settings").click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("open-add-session")).toBeEnabled();
    await page.getByTestId("open-add-session").click();
    await expect(page.getByTestId("side-unreachable")).toBeVisible();
    await page.getByTestId("add-name").fill("pm-y");
    // 0.1.111: the agents to choose from cannot be read either, so it is said before 「作成」 is pressed
    await expect(page.getByTestId("add-agent-block")).toContainText("接続できない");
    await expect(page.getByTestId("add-create")).toBeDisabled();
    await withMock(page, (m) => {
      m.centerReachable = true;
    });
    await expect(page.getByTestId("add-agent-block")).toHaveCount(0);
    await page.getByTestId("add-create").click();
    await expect(page.getByTestId("add-dialog")).toBeHidden();
  });
});
