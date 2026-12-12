import { test, expect } from "./fixtures";

// PC width (1024px and up): the desktop's main screen (MainBoard + AppHeader) with the web's controls only.
// Still to cover (next): approvals (approve / deny), re-login dialog, session settings save,
// sleep / wake, server max parallel, attachment drop.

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

  test("/s/<name> opens the main screen with that session picked", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    await page.goto("/s/beta");
    await expect(page.getByTestId("pane-row")).toBeVisible();
    await expect(page.locator('[data-testid="side-row"][data-name="beta"]')).toHaveAttribute("aria-current", "true");
  });

  test("typing in the terminal reaches the session", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await page.locator(".xterm").first().click();
    await page.keyboard.type("hi");
    await expect.poll(() => stack.inputs.filter((i) => i.session === "alpha").map((i) => i.data).join("")).toContain("hi");
  });

  test("attaching a picked file uploads its bytes", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    const upload = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions/alpha/attachments");
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("terminal-attach").click();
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
});
