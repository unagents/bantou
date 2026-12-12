import { devices } from "@playwright/test";
import { expect, test } from "./fixtures";

const TOKEN = "e2e-center-token-0123456789";
const screen = (page: import("@playwright/test").Page) => page.locator('[data-testid="terminal"] .xterm-rows');

test.describe("terminal page (phone, level 2)", () => {
  test("a row leads to the session's page, and its output shows", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    // everything the browser receives: the center's token must not be in any of it
    const seen: string[] = [];
    page.on("response", async (r) => {
      if (r.url().startsWith(stack.base)) seen.push(await r.text().catch(() => ""));
    });
    page.on("console", (m) => seen.push(m.text()));
    await page.goto("/");
    await page.getByTestId("side-link").first().click();
    await expect(page).toHaveURL(/\/s\/alpha$/);
    await expect.poll(() => stack.outputStreams("alpha")).toBeGreaterThan(0);
    stack.pushOutput("alpha", "hello-from-5b\r\n");
    await expect(screen(page)).toContainText("hello-from-5b");
    // the page told the pty its size (the desktop's behaviour, TerminalView unchanged)
    await expect.poll(() => stack.resizes.filter((r) => r.session === "alpha").length).toBeGreaterThan(0);
    expect(await page.content()).not.toContain(TOKEN);
    expect(seen.join("\n")).not.toContain(TOKEN);
  });

  test("keystrokes reach the center's input route", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await expect.poll(() => stack.outputStreams("alpha")).toBeGreaterThan(0);
    await page.getByTestId("terminal").click();
    await page.keyboard.type("echo-5b");
    await expect.poll(() => stack.inputs.filter((i) => i.session === "alpha").map((i) => i.data).join("")).toContain("echo-5b");
  });

  test("held input (inputLocked): the band shows, keys / paste / attach are not sent, and lifting it removes the band and sends again", async ({ page, stack }) => {
    stack.inputs.length = 0; // the stack is shared by the tests of a file: drop what earlier tests sent
    stack.center.log.length = 0;
    stack.setSessions(["alpha"], ["alpha"]);
    await page.goto("/s/alpha");
    await expect.poll(() => stack.outputStreams("alpha")).toBeGreaterThan(0);
    const band = page.getByTestId("terminal-lock");
    await expect(band).toContainText("center が指示を送っています");
    await expect(page.getByTestId("terminal-attach")).toBeDisabled();
    await page.getByTestId("terminal").click();
    await page.keyboard.type("held-text");
    await page.keyboard.press("Enter");
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData("text/plain", "pasted-text");
      dt.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "image.png", { type: "image/png" }));
      document.querySelector(".xterm-helper-textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(500);
    expect(stack.inputs.filter((i) => i.session === "alpha")).toEqual([]);
    expect(stack.center.log.some((r) => /attach/i.test(JSON.stringify(r.body ?? "") + String((r as { url?: string }).url ?? "")))).toBe(false);
    // lifted: the band goes, and typing reaches the center
    stack.setSessions(["alpha"]);
    await stack.pushSessionsEvent("update", "alpha");
    await expect(band).toHaveCount(0);
    await page.keyboard.type("after");
    await expect.poll(() => stack.inputs.filter((i) => i.session === "alpha").map((i) => i.data).join("")).toContain("after");
    expect(stack.inputs.map((i) => i.data).join("")).not.toContain("held-text");
  });

  test("two browsers on the same session both get its output", async ({ page, stack, browser }) => {
    stack.setSessions(["alpha"]);
    const ctx = await browser.newContext({ ...devices["Pixel 7"], extraHTTPHeaders: stack.headers, baseURL: stack.base });
    const other = await ctx.newPage();
    await page.goto("/s/alpha");
    await other.goto("/s/alpha");
    await expect.poll(() => stack.outputStreams("alpha")).toBeGreaterThanOrEqual(2);
    stack.pushOutput("alpha", "shared-line-1\r\n");
    await expect(screen(page)).toContainText("shared-line-1");
    await expect(screen(other)).toContainText("shared-line-1");
    stack.pushOutput("alpha", "shared-line-2\r\n");
    await expect(screen(page)).toContainText("shared-line-2");
    await expect(screen(other)).toContainText("shared-line-2");
    await ctx.close();
  });

  test("output pushed while the stream was down is replayed after the page reopens it", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.pushOutput("alpha", "before-open\r\n"); // sent before any browser asked
    await page.goto("/s/alpha");
    await expect(screen(page)).toContainText("before-open");
  });
});

test.describe("session bar", () => {
  test("the bar's remote button opens the session's remotes in a dialog, and it closes", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    stack.center.tools.set("remote_list", [
      { remote_id: "r-bar-alpha", owners: [], server: "srv-1", session: "alpha", state: "running", createdAt: "2026-11-20T00:00:00Z", model: "m-bar" },
      { remote_id: "r-bar-beta", owners: [], server: "srv-2", session: "beta", state: "stopped", createdAt: "2026-11-20T00:00:00Z" },
    ]);
    await page.goto("/s/alpha");
    const bar = page.getByTestId("session-bar");
    await expect(bar.getByTestId("session-bar-name")).toHaveText("alpha");
    const btn = bar.getByTestId("session-remote-open");
    await expect(btn.getByTestId("session-remote-running")).toHaveText("1");
    await expect(page.getByTestId("session-remote")).toHaveCount(0);
    await btn.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // only this session's remotes
    await expect(dialog.getByTestId("session-remote")).toHaveCount(1);
    await expect(dialog.getByTestId("session-remote")).toContainText("srv-1");
    await expect(dialog.getByTestId("session-remote-state")).toHaveText("running");
    await expect(dialog.getByTestId("session-remote-model")).toHaveText("m-bar");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("session-remote")).toHaveCount(0);
    expect(await page.content()).not.toContain(TOKEN);
  });

  test("the dialog's close button closes it", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("remote_list", [{ remote_id: "r-close", owners: [], server: "srv-1", session: "alpha", state: "running", createdAt: "2026-11-20T00:00:00Z" }]);
    await page.goto("/s/alpha");
    await page.getByTestId("session-bar").getByTestId("session-remote-open").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("session-remote")).toHaveCount(1);
    await dialog.getByRole("button", { name: /close|閉じる/i }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("the bar shows the context usage in detail and the instructions mark", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "connected", instructions: true, contextUsage: { usedTokens: 84000, windowTokens: 200000, percent: 42, updatedAt: "2026-11-03T10:00:00.000Z" } },
    ]);
    await page.goto("/s/alpha");
    const bar = page.getByTestId("session-bar");
    await expect(bar.getByTestId("context-usage")).toHaveText("ctx 42% 84k/200k");
    await expect(bar.getByTestId("context-usage")).toHaveAttribute("title", "コンテキスト使用量（2026-11-03T10:00:00.000Z 時点）");
    await expect(bar.getByTestId("session-instructions-mark")).toHaveCount(1);
    await expect(bar.getByTestId("session-unreachable")).toHaveCount(0);
  });

  test("the bar marks a center it cannot reach", async ({ page, stack }) => {
    stack.setSessions([]);
    stack.center.tools.set("sessions_unreachable", "center down" as never);
    await page.goto("/s/alpha");
    const bar = page.getByTestId("session-bar");
    await expect(bar.getByTestId("session-unreachable")).toHaveText("つながらない");
    await expect(bar.getByTestId("session-instructions-mark")).toHaveCount(0);
  });
});

test.describe("server / cap tab", () => {
  test("the cap card shows the center's remote_list", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("remote_list", [
      { remote_id: "r-5b-cap", owners: [], server: "srv-1", server_label: "host-a.example.test", session: "alpha", state: "stopped", createdAt: "2026-11-20T00:00:00Z", model: "m-5b" },
    ]);
    await page.goto("/");
    await page.getByTestId("tab-server").click();
    const card = page.getByTestId("cap-card");
    await expect(card.getByTestId("center-remote")).toHaveCount(1);
    await expect(card.getByTestId("center-remote")).toContainText("r-5b-cap");
    // the GraphQL `remotes` record carries the server's name (the card no longer shows a host label)
    await expect(card.getByTestId("center-remote")).toContainText("srv-1");
    await expect(page.getByTestId("center-remote-session")).toHaveText("alpha");
    expect(await page.content()).not.toContain(TOKEN);
  });

  test("an empty remote_list says so, and the server card opens the shared dialog with the server list", async ({ page, stack }) => {
    stack.center.tools.set("remote_list", []);
    stack.center.tools.set("rc_list", []);
    stack.center.tools.set("server_list", [{ name: "srv-1", host: "host-a.example.test", protocol: "2.0.0", last_seen: "2026-11-23T00:00:00Z" }]);
    await page.goto("/");
    await page.getByTestId("tab-server").click();
    await expect(page.getByTestId("center-remotes-none")).toBeVisible();
    await page.getByTestId("server-open").click();
    await expect(page.getByTestId("center-server-row")).toHaveCount(1);
    await expect(page.getByTestId("center-server-host")).toHaveText("host-a.example.test");
    await expect(page.getByTestId("center-server-name")).toHaveText("srv-1");
    await expect(page.getByTestId("center-server-version")).toHaveText("2.0.0");
  });
});
