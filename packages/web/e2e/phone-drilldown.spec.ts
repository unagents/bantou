import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions } from "./fixtures";

// Phone width (below 1024px): the drill-down (list → one session's terminal → back). Every operation of the PC width
// (pc-board.spec.ts) is started from the screen and followed to its result, at 360px and 390px wide.

// 1x1 transparent png.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** The page does not scroll sideways (nothing wider than the screen). */
async function noSideScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

for (const width of [360, 390]) {
  test.describe(`phone ${width}px drill-down`, () => {
    test.use({ viewport: { width, height: 780 } });

    test("list: entrances to add / approvals / center / server・cap; no center update / 接続 / app update", async ({ page, stack }) => {
      stack.setSessions(["alpha", "beta"]);
      await page.goto("/");
      await expect(page.getByTestId("side-row")).toHaveCount(2);
      for (const id of ["open-add-session", "open-approvals", "open-center", "tab-server"]) await expect(page.getByTestId(id)).toBeVisible();
      await expect(page.getByTestId("open-center-update")).toHaveCount(0);
      await expect(page.getByTestId("updater-control")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "接続", exact: true })).toHaveCount(0);
      await expect(page.getByTestId("pane-row")).toHaveCount(0);
      await noSideScroll(page);
    });

    test("a row opens the terminal page; the name shows once; back returns to the list", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/");
      await page.locator('[data-testid="side-row"][data-name="alpha"]').getByTestId("side-link").click();
      await expect(page).toHaveURL(/\/s\/alpha$/);
      await expect(page.getByTestId("session-bar-name")).toHaveText("alpha");
      await expect(page.getByText("alpha", { exact: true }).filter({ visible: true })).toHaveCount(1);
      for (const id of ["web-back", "phone-header-toggle", "phone-tab-chat", "phone-tab-changes", "composer-attach"]) await expect(page.getByTestId(id).first()).toBeVisible();
      await openPhoneActions(page);
      for (const id of ["session-remote-open", "session-settings-open", "session-sleep"]) await expect(page.getByTestId(id).first()).toBeVisible();
      await noSideScroll(page);
      // the session bar and the tools row: nothing overlaps
      const boxes = await page.locator('[data-testid="phone-session-top"] a, [data-testid="session-remote-open"], [data-testid="phone-session-tools"] button').evaluateAll((els) =>
        els.map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })),
      );
      for (const b of boxes) expect(b.r).toBeLessThanOrEqual(width);
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!, c = boxes[j]!;
          expect(a.r <= c.l + 0.5 || c.r <= a.l + 0.5 || a.b <= c.t + 0.5 || c.b <= a.t + 0.5).toBe(true);
        }
      await page.getByTestId("web-back").click();
      await expect(page.getByTestId("session-list-page")).toBeVisible();
    });

    test("activity marks: a needs-input row shows its mark and the summary counts it", async ({ page, stack }) => {
      // the real center's states are stopped / starting / connected / error: claude's activity is read only while connected
      stack.center.tools.set("session_list", [
        { name: "alpha", state: "connected", activity: "needs-input" },
        { name: "beta", state: "connected", activity: "idle" },
        { name: "gamma", state: "connected", activity: "needs-input" },
      ]);
      await page.goto("/");
      const mark = (n: string) => page.locator(`[data-testid="side-row"][data-name="${n}"]`).getByTestId("session-activity");
      await expect(mark("alpha")).toHaveAttribute("data-activity", "needs-input");
      await expect(mark("gamma")).toHaveAttribute("data-activity", "needs-input");
      await expect(mark("beta")).toHaveAttribute("data-activity", "idle");
      await expect(page.getByTestId("session-activity-summary-needs-input")).toHaveAttribute("data-count", "2");
      await expect(page.getByTestId("session-activity-summary-idle")).toHaveAttribute("data-count", "1");
      // alpha answered: the mark and the count follow
      stack.center.tools.set("session_list", [
        { name: "alpha", state: "connected", activity: "working" },
        { name: "beta", state: "connected", activity: "idle" },
        { name: "gamma", state: "connected", activity: "needs-input" },
      ]);
      await stack.pushSessionsEvent("activity", "alpha");
      await expect(mark("alpha")).not.toHaveAttribute("data-activity", "needs-input");
      await expect(page.getByTestId("session-activity-summary-needs-input")).toHaveAttribute("data-count", "1");
      await noSideScroll(page);
    });

    test("add session: typing a folder creates the session", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/");
      await page.getByTestId("open-add-session").click();
      await expect(page.getByTestId("add-dialog")).toBeVisible();
      await noSideScroll(page);
      await page.getByTestId("add-name").fill("gamma");
      await page.getByTestId("add-folder").fill("/work/gamma-dir");
      await page.getByTestId("add-create").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "createSession").map((m) => m.variables.name)).toEqual(["gamma"]);
      await expect(page.getByTestId("add-dialog")).toBeHidden();
    });

    test("approvals: the count shows; one is approved and one is rejected", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      stack.approvalAsk({ id: "ap-1", session: "alpha", question: "merge してよいか", options: ["merge する"] });
      stack.approvalAsk({ id: "ap-2", session: "alpha", question: "publish してよいか", options: ["publish する"] });
      await page.goto("/");
      const open = page.getByTestId("open-approvals");
      await expect(open).toHaveAttribute("data-count", "2");
      await open.click();
      const dialog = page.getByTestId("approval-dialog");
      await expect(dialog).toBeVisible();
      await noSideScroll(page);
      await dialog.locator('[data-testid="approval-item"][data-id="ap-1"]').first().getByTestId("approval-option").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "resolveApproval")).toEqual([{ name: "resolveApproval", variables: { id: "ap-1", option: "merge する" } }]);
      await dialog.locator('[data-testid="approval-item"][data-id="ap-2"]').first().getByTestId("approval-reject").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "rejectApproval")).toEqual([{ name: "rejectApproval", variables: { id: "ap-2" } }]);
    });

    test("center: 状態 / 共通の設定 / OpenSpec, and a server's max parallel is changed", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      stack.center.tools.set("server_max_parallel", [{ name: "srv-a", connected: true, supported: true, version: "2.4.0", maxParallel: { setting: null, default: 2, effective: 2 } }]);
      await page.goto("/");
      await page.getByTestId("open-center").click();
      const tabs = page.getByTestId("center-tabs");
      for (const t of ["状態", "共通の設定", "OpenSpec"]) await expect(tabs.getByRole("tab", { name: t })).toBeVisible();
      await expect(page.getByText("この PC の center")).toHaveCount(0);
      await expect(page.getByTestId("center-conn-url")).toHaveCount(0);
      await noSideScroll(page);
      const row = page.getByTestId("server-max-parallel-row").first();
      await row.locator('input[data-testid="server-max-parallel-input"], [data-testid="server-max-parallel-input"] input').first().fill("3");
      await row.getByTestId("server-max-parallel-save").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "setServerMaxParallel")).toEqual([{ name: "setServerMaxParallel", variables: { server: "srv-a", maxParallel: 3 } }]);
      for (const t of ["共通の設定", "OpenSpec"]) {
        await tabs.getByRole("tab", { name: t }).click();
        await noSideScroll(page);
      }
    });

    test("server・cap tab shows the cards", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/");
      await page.getByTestId("tab-server").click();
      await expect(page.getByTestId("server-cap-page")).toBeVisible();
      await noSideScroll(page);
    });

    test("conversation: sending reaches the session; a picked file is uploaded", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      stack.sendMessageRequests.length = 0;
      await page.getByTestId("composer-input").fill("hi");
      await page.getByTestId("composer-send").click();
      await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: "alpha", text: "hi" }]);
      const upload = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions/alpha/attachments");
      const chooser = page.waitForEvent("filechooser");
      await page.getByTestId("composer-attach").click();
      await (await chooser).setFiles({ name: "a.png", mimeType: "image/png", buffer: PNG });
      expect((await upload).headers()["content-type"]).toBe("image/png");
    });

    test("remote: the bar's remote opens the remote dialog", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await openPhoneActions(page);
      await page.getByTestId("session-remote-open").first().click();
      await expect(page.getByTestId("remote-dialog-body")).toBeVisible();
      await noSideScroll(page);
    });

    test("changes: the tabs switch the body between the terminal and the changes, keeping the terminal", async ({ page, stack }) => {
      stack.setSessions(["alpha", "beta"]);
      stack.center.tools.set("session_changes", [{ name: "add-login", title: "ログインを足す", status: "in-progress" }]);
      await page.goto("/s/alpha");
      const chat = page.getByTestId("phone-tab-chat");
      const changes = page.getByTestId("phone-tab-changes");
      await expect(page.getByTestId("phone-session-tabs")).toHaveAttribute("role", "tablist");
      await expect(chat).toHaveAttribute("role", "tab");
      await expect(chat).toHaveAttribute("aria-selected", "true");
      await expect(changes).toHaveAttribute("aria-selected", "false");
      // the tabs sit below the tools row and above the terminal
      const tools = (await page.getByTestId("phone-session-top").boundingBox())!;
      const tabs = (await page.getByTestId("phone-session-tabs").boundingBox())!;
      const term = page.getByTestId("terminal-page");
      await expect(term.getByTestId("conversation-session")).toBeVisible();
      const termBox = (await term.boundingBox())!;
      expect(tabs.y).toBeGreaterThanOrEqual(tools.y + tools.height - 0.5);
      expect(termBox.y).toBeGreaterThanOrEqual(tabs.y + tabs.height - 0.5);
      // the count is shown once the changes are read
      await expect(page.getByTestId("phone-tab-changes-count")).toHaveText("1");
      // mark the terminal's element: it must be the same one after the round trip (not made again)
      await term.getByTestId("conversation-session").evaluate((e) => e.setAttribute("data-e2e-mark", "kept"));
      await changes.click();
      await expect(changes).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const panel = page.getByTestId("phone-pane-changes").getByTestId("changes-panel");
      await expect(panel.getByTestId("changes-item-name")).toHaveText("add-login");
      await expect(term).toBeHidden();
      await noSideScroll(page);
      await chat.click();
      await expect(chat).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("phone-pane-changes")).toHaveCount(0);
      await expect(term.locator('[data-testid="conversation-session"][data-e2e-mark="kept"]')).toBeVisible();
      // fitted to the shown size: the conversation fills the page's height
      await expect.poll(async () => (await term.getByTestId("conversation-session").boundingBox())?.height ?? 0).toBeGreaterThan(termBox.height * 0.8);
      await noSideScroll(page);
      // another session's page starts on the chat
      await changes.click();
      await page.goto("/s/beta");
      await expect(page.getByTestId("phone-tab-chat")).toHaveAttribute("aria-selected", "true");
    });

    test("changes: with no changes the tab has no count", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      stack.center.tools.set("session_changes", []);
      await page.goto("/s/alpha");
      await page.getByTestId("phone-tab-changes").click();
      await expect(page.getByTestId("phone-pane-changes").getByTestId("changes-empty")).toBeVisible();
      await expect(page.getByTestId("phone-tab-changes-count")).toHaveCount(0);
    });

    test("session settings: one field is changed and saved", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await openPhoneActions(page);
      await page.getByTestId("session-settings-open").click();
      const field = page.getByTestId("settings-instructions");
      await expect(field).toBeVisible();
      // The fields show before the settings load, and the load replaces the draft: a value filled before then is lost
      // and save stays disabled (seen on a cold first run). Restart is enabled only once loaded.
      await expect(page.getByTestId("settings-restart")).toBeEnabled();
      await noSideScroll(page);
      await field.locator("textarea").or(field.and(page.locator("textarea"))).first().fill(`phone ${width}px の指示`);
      await page.getByTestId("settings-save").click();
      await expect
        .poll(() => stack.mutations.filter((m) => m.name === "updateSessionSettings").map((m) => [m.variables.name, (m.variables.settings as { instructions?: unknown }).instructions]))
        .toEqual([["alpha", `phone ${width}px の指示`]]);
    });

    test("sleep asks first (background unknown), then sleeps", async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: "beta", state: "connected", backgroundKnown: false }]);
      await page.goto("/s/beta");
      await openPhoneActions(page);
      await page.getByTestId("session-sleep").click();
      await page.getByTestId("sleep-confirm-continue").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "sleepSession")).toEqual([{ name: "sleepSession", variables: { name: "beta", ack: true } }]);
    });

    test("re-login: the URL shows and the code is sent", async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", auth: "login_required" }]);
      await page.goto("/s/alpha");
      await openPhoneActions(page);
      await page.getByTestId("phone-relogin-open").click();
      await expect(page.getByTestId("login-dialog")).toBeVisible();
      await noSideScroll(page);
      await page.getByTestId("login-start").click();
      await expect(page.getByTestId("login-url")).toHaveText("https://login.example.test/oauth?code=e2e");
      await page.getByTestId("login-code").fill("abc123#xyz");
      await page.getByTestId("login-send").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "submitSessionLoginCode")).toEqual([{ name: "submitSessionLoginCode", variables: { name: "alpha", code: "abc123#xyz" } }]);
    });
  });
}
