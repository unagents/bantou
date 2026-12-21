import { test, expect } from "./fixtures";

// PC width (1024px and up): the desktop's main screen (MainBoard + AppHeader) with the web's controls only.

// 1x1 transparent png.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test.describe("PC width main screen", () => {
  test("the header has the shared controls but not center update / 接続 / the app's update", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    await page.goto("/");
    await expect(page.getByTestId("pane-row")).toBeVisible();
    await expect(page.getByTestId("open-add-session")).toBeVisible();
    await expect(page.getByTestId("open-approvals")).toBeVisible();
    await expect(page.getByTestId("open-center-update")).toHaveCount(0);
    await expect(page.getByTestId("updater-control")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "接続", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("side-row")).toHaveCount(2);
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
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "connected", activity: "working" },
      { name: "beta", state: "connected", activity: "idle" },
      { name: "gamma", state: "connected", activity: "needs-input" },
    ]);
    await stack.pushSessionsEvent("activity", "alpha");
    await expect(mark("alpha")).not.toHaveAttribute("data-activity", "needs-input");
    await expect(page.getByTestId("session-activity-summary-needs-input")).toHaveAttribute("data-count", "1");
  });

  test("/s/<name> opens the main screen with that session picked", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    await page.goto("/s/beta");
    await expect(page.getByTestId("pane-row")).toBeVisible();
    await expect(page.locator('[data-testid="side-row"][data-name="beta"]')).toHaveAttribute("aria-current", "true");
  });

  test("typing in the composer sends the message to the session", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.sendMessageRequests.length = 0;
    await page.goto("/s/alpha");
    await page.getByTestId("composer-input").fill("hi");
    await page.getByTestId("composer-input").press("Enter");
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: "alpha", text: "hi" }]);
  });

  test("attaching a picked file uploads its bytes", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    const upload = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions/alpha/attachments");
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("composer-attach").click();
    await (await chooser).setFiles({ name: "a.png", mimeType: "image/png", buffer: PNG });
    expect((await upload).headers()["content-type"]).toBe("image/png");
  });

  test("the server・cap cards stay reachable from the header", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/");
    await page.getByTestId("tab-server").click();
    await expect(page.getByTestId("server-cap-page")).toBeVisible();
  });

  test("the center dialog has 状態 / 共通の設定 / OpenSpec and not この PC の center", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/");
    await page.getByTestId("open-center").click();
    const tabs = page.getByTestId("center-tabs");
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "状態" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "共通の設定" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "OpenSpec" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "この PC の center" })).toHaveCount(0);
    await expect(page.getByTestId("center-tab-panel-status")).toBeVisible();
    await tabs.getByRole("tab", { name: "共通の設定" }).click();
    await expect(page.getByTestId("center-tab-panel-status")).toBeHidden();
  });

  test("add session: typing a folder creates the session with that folder", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    const sent: { url: string; body: string; status: number }[] = [];
    page.on("requestfinished", async (r) => {
      if (r.method() !== "POST") return;
      const res = await r.response();
      sent.push({ url: r.url(), body: r.postData() ?? "", status: res?.status() ?? 0 });
    });
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    await expect(page.getByTestId("add-dialog")).toBeVisible();
    await page.getByTestId("add-name").fill("gamma");
    await page.getByTestId("add-folder").fill("/work/gamma-dir");
    await page.getByTestId("add-create").click();
    await expect.poll(() => sent.filter((x) => x.body.includes("/work/gamma-dir")).length).toBeGreaterThan(0);
    for (const x of sent.filter((x) => x.body.includes("/work/gamma-dir"))) expect(x.status, x.url).toBeLessThan(400);
    await expect(page.getByTestId("add-action-error")).toHaveCount(0);
    await expect(page.getByTestId("add-dialog")).toBeHidden();
  });

  test("the changes panel lists the picked session's changes", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("session_changes", [{ name: "add-login", title: "ログインを足す", status: "in-progress" }]);
    await page.goto("/s/alpha");
    const panel = page.getByTestId("changes-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("changes-item")).toHaveCount(1);
    await expect(panel.getByTestId("changes-item-name")).toHaveText("add-login");
    await expect(panel.getByTestId("changes-item-title")).toHaveText("ログインを足す");
  });

  test("the session bar's remote opens the remote dialog", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await page.getByTestId("session-remote-open").first().click();
    await expect(page.getByTestId("remote-dialog-body")).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("alpha の remote");
  });
  test("approvals: the header shows the waiting count; one is approved and one is rejected from the dialog", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.approvalAsk({ id: "ap-1", session: "alpha", question: "merge してよいか", options: ["merge する"] });
    stack.approvalAsk({ id: "ap-2", session: "alpha", question: "publish してよいか", options: ["publish する"] });
    await page.goto("/");
    const open = page.getByTestId("open-approvals");
    await expect(open).toHaveAttribute("data-count", "2");
    await open.click();
    const dialog = page.getByTestId("approval-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("approval-readonly-banner")).toHaveCount(0);
    const first = dialog.locator('[data-testid="approval-item"][data-id="ap-1"]').first();
    await first.getByTestId("approval-option").click();
    await expect.poll(() => stack.mutations.filter((m) => m.name === "resolveApproval")).toEqual([{ name: "resolveApproval", variables: { id: "ap-1", option: "merge する" } }]);
    const second = dialog.locator('[data-testid="approval-item"][data-id="ap-2"]').first();
    await second.getByTestId("approval-reject").click();
    await expect.poll(() => stack.mutations.filter((m) => m.name === "rejectApproval")).toEqual([{ name: "rejectApproval", variables: { id: "ap-2" } }]);
    await expect(page.getByTestId("approval-error")).toHaveCount(0);
    await expect(dialog.locator('[data-testid="approval-item"][data-id="ap-2"]').first().getByTestId("approval-status")).toContainText(/却下/);
  });
  test("sleep asks first (background unknown), then sleeps; opening the sleeping session wakes it", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [{ name: "alpha", state: "connected" }, { name: "beta", state: "connected", backgroundKnown: false }]);
    await page.goto("/s/alpha");
    await page.locator('[data-testid="session-row-menu"][data-name="beta"]').click();
    await page.getByRole("menuitem", { name: /スリープさせる/ }).click();
    await expect(page.getByTestId("sleep-confirm-continue")).toBeVisible();
    await page.getByTestId("sleep-confirm-continue").click();
    await expect.poll(() => stack.mutations.filter((m) => m.name === "sleepSession")).toEqual([{ name: "sleepSession", variables: { name: "beta", ack: true } }]);
    await stack.pushSessionsEvent("updated", "beta");
    await expect(page.locator('[data-testid="side-row"][data-name="beta"]').getByTestId("side-sleeping")).toBeVisible();
    await page.locator('[data-testid="side-row"][data-name="beta"]').click();
    await expect.poll(() => stack.mutations.filter((m) => m.name === "wakeSession")).toEqual([{ name: "wakeSession", variables: { name: "beta" } }]);
  });

  test("re-login: the session's 要再ログイン opens the dialog; the URL shows and the code is sent", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", auth: "login_required" }]);
    await page.goto("/s/alpha");
    await page.getByTestId("conversation-auth").first().click();
    await expect(page.getByTestId("login-dialog")).toBeVisible();
    await page.getByTestId("login-start").click();
    await expect(page.getByTestId("login-url")).toHaveText("https://login.example.test/oauth?code=e2e");
    await page.getByTestId("login-code").fill("abc123#xyz");
    await page.getByTestId("login-send").click();
    await expect.poll(() => stack.mutations.filter((m) => m.name === "submitSessionLoginCode")).toEqual([{ name: "submitSessionLoginCode", variables: { name: "alpha", code: "abc123#xyz" } }]);
    await expect(page.getByTestId("login-dialog")).toBeHidden();
    expect(stack.mutations.filter((m) => m.name === "startSessionLogin")).toEqual([{ name: "startSessionLogin", variables: { name: "alpha" } }]);
  });
  for (const [label, url] of [
    ["the short claude.ai URL", `https://claude.ai/oauth/authorize?${"a".repeat(43)}`],
    ["no URL (claude waits for a code)", null],
  ] as const) {
    test(`re-login with ${label}: the code field shows and the code is sent`, async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", auth: "login_required" }]);
      stack.center.tools.set("login_url", url as never);
      await page.goto("/s/alpha");
      await page.getByTestId("conversation-auth").first().click();
      await page.getByTestId("login-start").click();
      await expect(page.getByTestId("login-code")).toBeVisible();
      if (url) await expect(page.getByTestId("login-url")).toHaveText(url);
      else {
        await expect(page.getByTestId("login-url")).toHaveCount(0);
        await expect(page.getByTestId("login-url-missing")).toContainText("再ログインの dialog に出る URL");
      }
      await page.getByTestId("login-code").fill("abc123#xyz");
      await page.getByTestId("login-send").click();
      await expect(page.getByTestId("login-dialog")).toBeHidden();
    });
  }
  test("dropping a file on the conversation uploads it", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect(page.getByTestId("conversation-session")).toBeVisible();
    const upload = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions/alpha/attachments");
    const dt = await page.evaluateHandle((b64) => {
      const d = new DataTransfer();
      d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }));
      return d;
    }, PNG.toString("base64"));
    await page.getByTestId("conversation-session").dispatchEvent("drop", { dataTransfer: dt });
    expect((await upload).headers()["content-type"]).toBe("image/png");
  });

  test("the center dialog changes a server's max parallel", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("server_max_parallel", [{ name: "srv-a", connected: true, supported: true, version: "2.4.0", maxParallel: { setting: null, default: 2, effective: 2 } }]);
    await page.goto("/");
    await page.getByTestId("open-center").click();
    const row = page.getByTestId("server-max-parallel-row").first();
    await expect(row).toBeVisible();
    await row.locator('input[data-testid="server-max-parallel-input"], [data-testid="server-max-parallel-input"] input').first().fill("3");
    await row.getByTestId("server-max-parallel-save").click();
    await expect.poll(() => stack.mutations.filter((m) => m.name === "setServerMaxParallel")).toEqual([{ name: "setServerMaxParallel", variables: { server: "srv-a", maxParallel: 3 } }]);
    await expect(page.getByTestId("server-max-parallel-row-error")).toHaveCount(0);
  });
  test("session settings: one field is changed and saved; the center gets it", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/");
    await page.locator('[data-testid="session-settings-open"][data-name="alpha"]').click();
    const field = page.getByTestId("settings-instructions");
    await expect(field).toBeVisible();
    await field.locator("textarea").or(field.and(page.locator("textarea"))).first().fill("e2e の指示");
    await page.getByTestId("settings-save").click();
    await expect
      .poll(() => stack.mutations.filter((m) => m.name === "updateSessionSettings").map((m) => [m.variables.name, (m.variables.settings as { instructions?: unknown }).instructions]))
      .toEqual([["alpha", "e2e の指示"]]);
    await expect(page.getByTestId("settings-error")).toHaveCount(0);
  });
});
