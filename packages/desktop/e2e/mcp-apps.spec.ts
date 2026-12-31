import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { Seed } from "./mock/bantou";
import { E2E_DIR } from "./paths";
import { boardSeed } from "./seed";

// The MCP Apps host in the settings (docs/design/mcp-apps-host.md chapters 6 and 7): list the tools of a saved connection, open the
// UI of a tool in the sandbox iframe, run the tool, and the consent for what the View asks. The Center is the mock, answering from
// the contract fixture of packages/center; the sandbox proxy is the real HTML, served here from another origin with the
// Content-Security-Policy of its `csp` query as a header (what src-tauri/src/mcp_app_sandbox.rs does in the desktop).

const ROOT = path.resolve(E2E_DIR, "../..");
const contract = JSON.parse(readFileSync(path.join(ROOT, "center/test/fixtures/mcp-apps/contract.json"), "utf8"));
const PROXY_HTML = readFileSync(path.join(ROOT, "ui/mcp-app/sandbox-proxy.html"), "utf8");
const SANDBOX_URL = "http://mcp-app-sandbox.test/proxy.html";

const APPS = contract.connection.name as string; // fixture-apps
const PLAIN = contract.connection.otherName as string; // fixture-plain
const mcpApps: NonNullable<Seed["mcpApps"]> = {
  sandboxUrl: SANDBOX_URL,
  tools: { [APPS]: contract.tools.ok, [PLAIN]: contract.tools.plainServer, broken: contract.tools.unreachable },
  open: { show_counter: contract.open.ok },
  call: { show_counter: contract.call.userShowCounter.response, increment: contract.call.viewIncrement.response },
};
const SERVERS = {
  mcpServers: {
    [APPS]: { type: "http", url: "https://apps.example/mcp" },
    [PLAIN]: { type: "http", url: "https://plain.example/mcp" },
    broken: { type: "http", url: "https://broken.example/mcp" },
  },
};

type Op = { op: string; variables: Record<string, unknown> };
type Mock = { mcpAppOps: Op[]; calls: { cmd: string; args?: Record<string, unknown> }[] };

/** Run `fn(mock)` in the page. `fn` is serialized: it must not capture anything. */
const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;
const ops = (page: Page) => mock(page, (m) => m.mcpAppOps);
const opNames = async (page: Page) => (await ops(page)).map((o) => o.op);

/** Serve the sandbox proxy from another origin, the policy of the `csp` query as the header. */
const serveSandbox = (page: Page) =>
  page.route("http://mcp-app-sandbox.test/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: {
        "content-security-policy": new URL(route.request().url()).searchParams.get("csp") ?? "default-src 'none'",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
      body: PROXY_HTML,
    }),
  );

/**
 * Open the MCPツール tab of the center settings. #261: showing the tab reads the tools of every saved connection once (`reads` = how many
 * of them reach the mock: 0 against a center without the API). That read is checked here (McpAppTools only, one per connection, no tool
 * call) and then forgotten, so each test below counts only what its own presses send.
 */
const openCommon = async (page: Page, reads = 3) => {
  await page.goto("/");
  // the connections are the saved center-wide ones, shown in the MCPツール tab
  await page.evaluate((servers) => {
    (window as unknown as { __BANTOU_MOCK__: { centerCommonSettings: Record<string, unknown> } }).__BANTOU_MOCK__.centerCommonSettings = { mcpServers: servers };
  }, SERVERS.mcpServers);
  await page.getByTestId("open-center").click();
  await page.getByRole("tab", { name: "MCPツール", exact: true }).click();
  await expect(page.getByTestId("mcp-tools-list")).toBeVisible();
  // #265: the panel draws no list in this tab (the table is the list): it is there to read the tools and to show the opened App.
  await expect(page.getByTestId("center-common-mcp-apps")).toHaveCount(1);
  await expect.poll(async () => (await ops(page)).length).toBe(reads);
  await page.waitForTimeout(300);
  const sent = await ops(page);
  expect(sent.map((o) => o.op)).toEqual(Array(reads).fill("McpAppTools"));
  expect(sent.map((o) => (o.variables.target as { name: string }).name).sort()).toEqual(reads ? [APPS, PLAIN, "broken"].sort() : []);
  await mock(page, (m) => {
    m.mcpAppOps.length = 0;
  });
};
/** #261: the button of a connection's row in the MCPツール list, shown only where the server declares a direct entry point. */
const direct = (page: Page, name?: string) => page.locator(`[data-testid="mcp-tools-direct-open"]${name ? `[data-name="${name}"]` : ""}`);
/**
 * The panel of one place. `center-common` = the MCPツール tab of the center settings (#265: the table is the list, the panel only reads
 * the tools and lays the opened App over the dialog). `settings` = a session's settings: the tools are listed, opened and run by hand.
 */
const panel = (P: string) => {
  const by = (page: Page, id: string, name?: string) => page.locator(`[data-testid="${P}-mcp-app-${id}"]${name ? `[data-name="${name}"]` : ""}`);
  /** The "open" button of one tool. */
  const openOf = (page: Page, name: string, tool: string) => by(page, "open", name).and(page.locator(`[data-tool="${tool}"]`));
  const list = async (page: Page, name: string) => {
    await by(page, "list", name).click();
    await expect(by(page, "status", name)).toBeVisible();
  };
  /** The View: the document the proxy wrote into its inner iframe. */
  const view = (page: Page) => page.frameLocator(`[data-testid="${P}-mcp-app-frame"]`).frameLocator("iframe");
  return { P, by, openOf, list, view };
};
const { by, view } = panel("center-common");
const S = panel("settings");
/** Open the settings of a session with the three connections in its form (the panel takes the names from the form). Nothing is read. */
const openSession = async (page: Page) => {
  await page.goto("/");
  await page.locator("[data-testid=session-settings-open][data-name=careery]").click();
  await expect(page.getByTestId("settings-mcp-servers")).toBeVisible();
  await page.getByTestId("settings-mcp-servers").fill(JSON.stringify(SERVERS, null, 2));
};
/** The dialog of the center settings (the content of its UModal). */
const DIALOG = '[role="dialog"][data-slot="content"]';

test.describe("settings: MCP Apps of the saved connections", () => {
  test.use({ seed: { ...boardSeed, mcpApps } });

  test("showing the tab reads the tools of each connection and calls none; the tab draws no list of tools and no button to open one", async ({ page }) => {
    // openCommon checks the read of the tab (one McpAppTools per connection, nothing else); after it nothing more is asked until a press.
    await openCommon(page);
    await page.waitForTimeout(300);
    expect(await opNames(page)).toEqual([]);
    // #265: the table of connections is the only list of this tab.
    await expect(by(page, "server")).toHaveCount(0);
    await expect(by(page, "list")).toHaveCount(0);
    await expect(by(page, "tool")).toHaveCount(0);
    await expect(by(page, "open")).toHaveCount(0);
    await expect(by(page, "view")).toHaveCount(0);
  });

  test("#265: the connections are a table with a header, one row each: the name on the left, the settings button at the right end, no URL", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    const table = page.getByTestId("mcp-tools-list");
    await expect(table.locator("thead th")).toHaveText(["接続名", "設定App"]);
    const rows = page.getByTestId("mcp-tools-row");
    await expect(rows).toHaveCount(3);
    expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-name")))).toEqual([APPS, PLAIN, "broken"]);
    // Every row has the same height, with or without a button.
    await expect(direct(page, APPS)).toBeVisible();
    const heights = await page.getByTestId("mcp-tools-row-head").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(heights).toHaveLength(3);
    expect(new Set(heights).size).toBe(1);
    // The button: named 設定, right of the name, at the right end of the table.
    await expect(direct(page, APPS)).toHaveText("設定");
    const row = page.locator(`[data-testid="mcp-tools-row"][data-name="${APPS}"]`);
    const name = (await row.getByTestId("mcp-tools-row-toggle").boundingBox())!;
    const button = (await direct(page, APPS).boundingBox())!;
    const whole = (await table.boundingBox())!;
    expect(button.x).toBeGreaterThanOrEqual(name.x + name.width - 1);
    expect(whole.x + whole.width - (button.x + button.width)).toBeLessThan(24);
    expect(Math.abs(name.x - whole.x)).toBeLessThan(2);
    // Only the names: no URL of a connection is in the table.
    await expect(table).not.toContainText("example/mcp");
    await expect(table).not.toContainText("https://");
  });

  test("#265: the App is shown inside the same settings dialog in place of the table, with no arguments and no run button; going back shows the table as it was", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    // A state of the tab: the form of another connection is open.
    const other = page.locator(`[data-testid="mcp-tools-row"][data-name="${PLAIN}"]`);
    await other.getByTestId("mcp-tools-row-toggle").click();
    await expect(other).toHaveAttribute("data-open", "true");
    const dialog = page.locator(DIALOG);
    await expect(dialog).toHaveCount(1);

    await direct(page, APPS).click();
    const shown = by(page, "view");
    await expect(shown).toHaveAttribute("data-ready", "true");
    await expect(shown).toHaveAttribute("data-screen", "true");
    // The internal names (connection / tool) are not shown on the screen; back is.
    await expect(by(page, "title")).toHaveCount(0);
    await expect(shown).not.toContainText(`${APPS} /`);
    await expect(by(page, "close")).toBeVisible();
    await expect(by(page, "close")).toHaveText("MCPツールへ戻る");
    await expect(view(page).locator("#v")).toHaveText("0");
    await expect(by(page, "args")).toHaveCount(0);
    await expect(by(page, "run")).toHaveCount(0);
    // The one run of the open has been answered, and its success is not told (no "実行した" of the run by hand).
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppCallTool").length).toBe(1);
    await page.waitForTimeout(300);
    await expect(by(page, "run-note")).toHaveCount(0);
    await expect(shown).not.toContainText("実行した");

    // The same dialog, and the View is a part of its flow: no second dialog, no layer, no backdrop.
    await expect(dialog).toHaveCount(1);
    await expect(dialog.locator('[data-testid="center-common-mcp-app-view"]')).toHaveCount(1);
    await expect(by(page, "backdrop")).toHaveCount(0);
    await expect(shown).not.toHaveAttribute("role", "dialog");
    expect(await shown.evaluate((el) => getComputedStyle(el).position)).not.toBe("fixed");
    // The table and the tabs are not shown while the App is (they are kept), and there is no common save button.
    await expect(page.getByTestId("mcp-tools-list")).toBeHidden();
    await expect(page.getByTestId("mcp-tools-add")).toBeHidden();
    await expect(page.getByTestId("center-tabs")).toBeHidden();
    await expect(dialog.getByTestId("settings-save")).toHaveCount(0);
    // The dialog stays inside the viewport, and the iframe is as tall as the View says (no stretched box).
    const vp = page.viewportSize()!;
    await expect
      .poll(async () => {
        const d = (await dialog.boundingBox())!;
        const o = (await shown.boundingBox())!;
        const f = (await by(page, "frame").boundingBox())!;
        const h = await by(page, "frame").evaluate((el) => parseFloat((el as HTMLElement).style.height));
        return d.y >= 0 && d.y + d.height <= vp.height && d.x >= 0 && d.x + d.width <= vp.width && o.x >= d.x && o.x + o.width <= d.x + d.width && f.width > 300 && h > 0 && Math.abs(f.height - h) <= 1;
      })
      .toBe(true);

    // Back: the App's session ends, and the same dialog shows the tab as it was left (the tabs, the table, the opened form).
    await by(page, "close").click();
    await expect(shown).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    await expect(dialog).toHaveCount(1);
    await expect(page.getByTestId("center-tabs")).toBeVisible();
    await expect(page.getByTestId("mcp-tools-list")).toBeVisible();
    await expect(other).toHaveAttribute("data-open", "true");
    await expect(other.getByTestId("mcp-tools-row-detail")).toBeVisible();
    await expect(page.getByTestId("mcp-tools-add")).toBeVisible();
    const names = await opNames(page);
    expect(names.filter((o) => o === "McpAppOpen")).toHaveLength(1);
    expect(names.filter((o) => o === "McpAppCallTool")).toHaveLength(1);
    expect(names.filter((o) => o === "McpAppClose")).toHaveLength(1);
  });

  test("#265: the MCPツール tab saves in its own forms only: the common save button is not drawn there, and is on the other tabs", async ({ page }) => {
    await openCommon(page);
    const dialog = page.locator(DIALOG);
    await expect(dialog.getByTestId("settings-save")).toHaveCount(0);
    // the forms of the tab keep their own save
    const row = page.locator(`[data-testid="mcp-tools-row"][data-name="${APPS}"]`);
    await row.getByTestId("mcp-tools-row-toggle").click();
    await expect(row.getByTestId("mcp-tool-save")).toBeVisible();
    await expect(dialog.getByTestId("settings-save")).toHaveCount(0);
    await page.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(dialog.getByTestId("settings-save")).toBeVisible();
    await page.getByRole("tab", { name: "MCPツール", exact: true }).click();
    await expect(dialog.getByTestId("settings-save")).toHaveCount(0);
  });

  test("a session's settings list the tools of each connection on a press and offer the UI only where there is one", async ({ page }) => {
    await openSession(page);
    await page.waitForTimeout(300);
    expect(await opNames(page)).toEqual([]);
    await S.list(page, APPS);
    await expect(S.by(page, "status", APPS)).toHaveAttribute("data-kind", "ok");
    const tools = page.locator(`[data-testid="${S.P}-mcp-app-tool"][data-name="${APPS}"]`);
    await expect(tools).toHaveCount((contract.tools.ok.tools as unknown[]).length);
    await expect(tools.and(page.locator('[data-tool="show_counter"]'))).toHaveAttribute("data-kind", "ui");
    // "open" is offered exactly for the tools shown as having a UI.
    await expect(S.openOf(page, APPS, "show_counter")).toHaveCount(1);
    const withUi = await tools.and(page.locator('[data-kind="ui"]')).evaluateAll((els) => els.map((e) => e.getAttribute("data-tool")));
    expect(await S.by(page, "open", APPS).evaluateAll((els) => els.map((e) => e.getAttribute("data-tool")))).toEqual(withUi);
    expect(withUi.length).toBeLessThan((contract.tools.ok.tools as unknown[]).length);

    await S.list(page, PLAIN);
    await expect(S.by(page, "status", PLAIN)).toHaveAttribute("data-kind", "ok");
    await expect(page.locator(`[data-testid="${S.P}-mcp-app-tool"][data-name="${PLAIN}"]`)).toHaveCount(1);
    await expect(S.by(page, "open", PLAIN)).toHaveCount(0);

    await S.list(page, "broken");
    await expect(S.by(page, "status", "broken")).not.toHaveAttribute("data-kind", "ok");
    await expect(page.locator(`[data-testid="${S.P}-mcp-app-tool"][data-name="broken"]`)).toHaveCount(0);

    await expect.poll(async () => (await opNames(page)).length).toBe(3);
    const sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppTools", "McpAppTools"]);
    expect(sent.map((o) => (o.variables.target as { name: string }).name)).toEqual([APPS, PLAIN, "broken"]);
  });

  test("open shows the UI in the sandbox without calling a tool; run, the View's tool call and its link each need the user", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "show_counter").click();
    const panel = S.by(page, "view");
    await expect(panel).toHaveAttribute("data-ready", "true");
    await expect(panel).toHaveAttribute("data-tool", "show_counter");
    await expect(S.view(page).locator("#v")).toHaveText("-");
    // Listing and opening called no tool.
    expect(await opNames(page)).toEqual(["McpAppTools", "McpAppOpen"]);
    expect((await ops(page))[1].variables.toolName).toBe("show_counter");

    // Run (the user): origin USER, the result reaches the View.
    await S.by(page, "args").fill('{"label":"a"}');
    await S.by(page, "run").click();
    await expect(S.view(page).locator("#v")).toHaveText("0");
    await expect(S.by(page, "run-note")).toHaveText("実行した");
    let sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppOpen", "McpAppCallTool"]);
    expect(sent[2].variables).toMatchObject({ appSessionId: contract.connection.appSessionId, name: "show_counter", arguments: { label: "a" }, origin: "USER" });

    // The View asks for a tool: nothing is sent before the user answers, and a refusal sends nothing.
    await S.view(page).locator("#inc").click();
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await expect(S.by(page, "ask-detail")).toContainText('"by": 1');
    expect(await opNames(page)).toHaveLength(3);
    await S.by(page, "ask-no").click();
    await expect(S.by(page, "ask")).toBeHidden();
    await expect(S.view(page).locator("#v")).toHaveText("0");
    expect(await opNames(page)).toHaveLength(3);

    // Allowed: origin VIEW, the result goes back to the View.
    await S.view(page).locator("#inc").click();
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await S.by(page, "ask-yes").click();
    await expect(S.view(page).locator("#v")).toHaveText("1");
    sent = await ops(page);
    expect(sent).toHaveLength(4);
    expect(sent[3]).toMatchObject({ op: "McpAppCallTool", variables: { name: "increment", arguments: { by: 1 }, origin: "VIEW" } });

    // A link of the View: shown to the user first, opened outside only after the consent.
    await S.view(page).locator("#link").click();
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "link");
    await expect(S.by(page, "ask-detail")).toHaveText("https://example.com/");
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
    await S.by(page, "ask-yes").click();
    await expect.poll(() => mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(true);

    // Close: the app session is closed at the center, the iframe is gone.
    await S.by(page, "close").click();
    await expect(panel).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    sent = await ops(page);
    expect(sent.at(-1)!.variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
    expect(sent.filter((o) => o.op === "McpAppCallTool")).toHaveLength(2);
  });

  test("two requests of the View at once: the one shown stays, the answer goes to the one shown, the next is asked after it", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");

    // The first request is shown; the second arrives while it is shown and must not replace it.
    await S.view(page).locator("#inc").click();
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "tool");
    const first = await S.by(page, "ask").getAttribute("data-ask-id");
    expect(first).toBeTruthy();
    await S.view(page).locator("#link").click();
    await page.waitForTimeout(300);
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await expect(S.by(page, "ask")).toHaveAttribute("data-ask-id", first!);
    await expect(S.by(page, "ask-detail")).toContainText('"by": 1');
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);

    // The consent goes to the request that was shown: the tool is called, the link is not opened.
    await S.by(page, "ask-yes").click();
    await expect.poll(async () => (await ops(page)).filter((o) => o.op === "McpAppCallTool").length).toBe(1);
    const call = (await ops(page)).find((o) => o.op === "McpAppCallTool")!;
    expect(call.variables).toMatchObject({ name: "increment", arguments: { by: 1 }, origin: "VIEW" });
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);

    // The waiting request is asked next, as a request of its own; a refusal opens nothing.
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "link");
    await expect(S.by(page, "ask")).not.toHaveAttribute("data-ask-id", first!);
    await expect(S.by(page, "ask-detail")).toHaveText("https://example.com/");
    await S.by(page, "ask-no").click();
    await expect(S.by(page, "ask")).toBeHidden();
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toHaveLength(1);
  });

  test("closing refuses the request shown and the ones waiting", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    await S.view(page).locator("#inc").click();
    await expect(S.by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await S.view(page).locator("#link").click();
    await page.waitForTimeout(300);

    await S.by(page, "close").click();
    await expect(S.by(page, "view")).toHaveCount(0);
    await expect(S.by(page, "ask")).toBeHidden();
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
  });

  test("#268: the consent is drawn above the View; when the View's request ends it leaves the screen, and nothing is called for it", async ({ page }, testInfo) => {
    await serveSandbox(page);
    await openCommon(page);
    // #265: the App of the tab is opened by the row's settings button, which runs the declared tool once.
    await direct(page, APPS).click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppCallTool").length).toBe(1);
    await expect(view(page).locator("#v")).toHaveText("0");
    // That run is forgotten: what follows counts only what the View's requests send.
    await mock(page, (m) => {
      m.mcpAppOps.length = 0;
    });

    // The View asks for a tool: the consent is in sight, above the View, in the same settings modal.
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await expect(by(page, "ask")).toBeInViewport();
    // #265: the App replaces the table inside the one settings dialog; the consent is in that dialog.
    await expect(page.locator(DIALOG)).toHaveCount(1);
    await expect(page.locator(DIALOG).locator('[data-testid="center-common-mcp-app-ask"]')).toHaveCount(1);
    const askBox = (await by(page, "ask").boundingBox())!;
    const frameBox = (await by(page, "frame").boundingBox())!;
    expect(askBox.y + askBox.height).toBeLessThanOrEqual(frameBox.y);
    await page.screenshot({ path: testInfo.outputPath("268-1-ask-above-view.png") });

    // The View's request ends (what the View's SDK sends when its request times out): the consent leaves the screen, nothing is sent.
    await view(page)
      .locator("#inc")
      .evaluate(() => {
        const w = window as unknown as { n: number };
        parent.postMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: w.n - 1, reason: "timeout" } }, "*");
      });
    await expect(by(page, "ask")).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath("268-2-ask-withdrawn.png") });
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");

    // The withdrawn consent consented to nothing: the next request is asked again, and only its own yes calls the tool.
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);
    await by(page, "ask-yes").click();
    await expect(view(page).locator("#v")).toHaveText("1");
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toHaveLength(1);

    // The consent of a link is drawn in the same place.
    await view(page).locator("#link").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "link");
    await expect(by(page, "ask")).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("268-3-link-ask.png") });
    await by(page, "ask-no").click();
    await expect(by(page, "ask")).toBeHidden();
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
  });

  test("opening while the close is still on its way keeps the new View; the old close closes the old session once", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");

    // Close and open in the same task: the open starts before the close has finished.
    await page.evaluate(
      ([closeSel, openSel]) => {
        (document.querySelector(closeSel) as HTMLElement).click();
        (document.querySelector(openSel) as HTMLElement).click();
      },
      [`[data-testid="${S.P}-mcp-app-close"]`, `[data-testid="${S.P}-mcp-app-open"][data-name="${APPS}"][data-tool="show_counter"]`],
    );
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppOpen").length).toBe(2);
    await expect(S.by(page, "view")).toHaveCount(1);
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(S.by(page, "view")).toHaveAttribute("data-tool", "show_counter");
    await expect(S.view(page).locator("#v")).toHaveText("-");

    // The old close does not take the new View away afterwards, and it reached the center once, before the second open.
    await page.waitForTimeout(500);
    await expect(S.by(page, "view")).toHaveCount(1);
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    const sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppOpen", "McpAppClose", "McpAppOpen"]);
    expect(sent[2].variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
  });

  test("a run answered after its View was closed and opened again leaves the new View alone", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");

    // The run's answer is held back; the View is closed and opened again before it arrives.
    await mock(page, (m) => {
      m.mcpAppDelayMs = { McpAppCallTool: 1500 };
    });
    await S.by(page, "run").click();
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppCallTool").length).toBe(1);
    await S.by(page, "close").click();
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppOpen").length).toBe(2);

    // The late answer of the old run writes nothing into the new View: no note, nothing running, the value untouched.
    await page.waitForTimeout(2000);
    await expect(S.by(page, "run-note")).toHaveText("");
    await expect(S.by(page, "cancel")).toHaveCount(0);
    await expect(S.by(page, "run")).toBeEnabled();
    await expect(S.view(page).locator("#v")).toHaveText("-");

    // The new View runs on its own.
    await mock(page, (m) => {
      m.mcpAppDelayMs = {};
    });
    await S.by(page, "run").click();
    await expect(S.by(page, "run-note")).toHaveText("実行した");
    await expect(S.view(page).locator("#v")).toHaveText("0");
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toHaveLength(2);
  });

  test("opening while a slow close is still answered waits for it, then shows the new View once", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");

    await mock(page, (m) => {
      m.mcpAppDelayMs = { McpAppClose: 1200 };
    });
    await S.by(page, "close").click();
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    await S.openOf(page, APPS, "show_counter").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(S.view(page).locator("#v")).toHaveText("-");

    // After the slow close has been answered the new View is still there, and the center saw one close, before the second open.
    await page.waitForTimeout(1500);
    await expect(S.by(page, "view")).toHaveCount(1);
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    expect(await opNames(page)).toEqual(["McpAppTools", "McpAppOpen", "McpAppClose", "McpAppOpen"]);
  });

  // ---- #261: the direct entry point of a connection (E3 to E7)

  test("#261 E3/E4: the button is shown only for the connection that declares a direct entry point, and pressing it does not open the row", async ({ page }) => {
    await serveSandbox(page);
    // E3: openCommon has checked that showing the tab read each connection once, with no tool call and no press of a list button.
    await openCommon(page);
    await expect(direct(page)).toHaveCount(1);
    await expect(direct(page, APPS)).toBeVisible();
    await expect(direct(page, PLAIN)).toHaveCount(0);
    await expect(direct(page, "broken")).toHaveCount(0);

    const row = page.locator(`[data-testid="mcp-tools-row"][data-name="${APPS}"]`);
    await expect(row).toHaveAttribute("data-open", "false");
    await direct(page, APPS).click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(row).toHaveAttribute("data-open", "false");
    await expect(page.getByTestId("mcp-tools-row-detail")).toHaveCount(0);
  });

  test("#261 E5/E6/E7: one press opens the declared tool's UI, runs the tool once after the initialization, and close ends the session", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await direct(page, APPS).click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(by(page, "view")).toHaveAttribute("data-tool", "show_counter");
    // The result of the one run reaches the View, with no further press.
    await expect(view(page).locator("#v")).toHaveText("0");
    await page.waitForTimeout(500);
    let sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppOpen", "McpAppCallTool"]);
    expect(sent[0].variables).toMatchObject({ target: { name: APPS }, toolName: "show_counter" });
    expect(sent[1].variables).toMatchObject({ appSessionId: contract.connection.appSessionId, name: "show_counter", arguments: {}, origin: "USER" });
    expect(sent[1].variables.arguments).toEqual({});

    // #265: nothing to run by hand here (no arguments, no run button): the one run of the open is the only call.
    await expect(by(page, "args")).toHaveCount(0);
    await expect(by(page, "run")).toHaveCount(0);

    await by(page, "close").click();
    await expect(by(page, "view")).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    sent = await ops(page);
    expect(sent.at(-1)!.variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
    expect(sent.filter((o) => o.op === "McpAppOpen")).toHaveLength(1);
    expect(sent.filter((o) => o.op === "McpAppCallTool")).toHaveLength(1);
  });

  test("#261 E7: the direct run answered after its View was closed reaches nothing and is not run again", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await mock(page, (m) => {
      m.mcpAppDelayMs = { McpAppCallTool: 1500 };
    });
    await direct(page, APPS).click();
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppCallTool").length).toBe(1);
    await by(page, "close").click();
    await expect(by(page, "view")).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).includes("McpAppClose")).toBe(true);

    await page.waitForTimeout(2000);
    await expect(by(page, "view")).toHaveCount(0);
    const names = await opNames(page);
    expect(names.filter((o) => o === "McpAppOpen")).toHaveLength(1);
    expect(names.filter((o) => o === "McpAppCallTool")).toHaveLength(1);
    expect(names.filter((o) => o === "McpAppClose")).toHaveLength(1);
  });

  test("a session's settings ask for the session's connection", async ({ page }) => {
    await page.goto("/");
    await page.locator("[data-testid=session-settings-open][data-name=careery]").click();
    await expect(page.getByTestId("settings-mcp-servers")).toBeVisible();
    await page.getByTestId("settings-mcp-servers").fill(JSON.stringify(SERVERS, null, 2));
    await page.locator(`[data-testid="settings-mcp-app-list"][data-name="${APPS}"]`).click();
    await expect(page.locator(`[data-testid="settings-mcp-app-status"][data-name="${APPS}"]`)).toHaveAttribute("data-kind", "ok");
    const sent = await ops(page);
    expect(sent).toHaveLength(1);
    expect(sent[0].variables.target).toMatchObject({ session: "careery", name: APPS });
  });

  test("closing a session's settings while its View is open closes the View's session once", async ({ page }) => {
    await serveSandbox(page);
    await page.goto("/");
    await page.locator("[data-testid=session-settings-open][data-name=careery]").click();
    await expect(page.getByTestId("settings-mcp-servers")).toBeVisible();
    await page.getByTestId("settings-mcp-servers").fill(JSON.stringify(SERVERS, null, 2));
    await page.locator(`[data-testid="settings-mcp-app-list"][data-name="${APPS}"]`).click();
    await expect(page.locator(`[data-testid="settings-mcp-app-status"][data-name="${APPS}"]`)).toHaveAttribute("data-kind", "ok");
    await page.locator(`[data-testid="settings-mcp-app-open"][data-name="${APPS}"][data-tool="show_counter"]`).click();
    await expect(page.getByTestId("settings-mcp-app-view")).toHaveAttribute("data-ready", "true");
    expect(await opNames(page)).toEqual(["McpAppTools", "McpAppOpen"]);

    // The dialog goes away with the panel in it: the View is dropped and the center is told once, for this View's session.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-mcp-servers")).toHaveCount(0);
    await expect(page.getByTestId("settings-mcp-app-view")).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    await page.waitForTimeout(500);
    const sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppOpen", "McpAppClose"]);
    expect(sent[2].variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
    expect(sent[1].variables.target).toMatchObject({ session: "careery", name: APPS });
  });
});

test.describe("settings: a direct entry point whose UI cannot be opened", () => {
  test.use({ seed: { ...boardSeed, mcpApps: { ...mcpApps, open: {} } } });

  test("#261 E5: the failure is shown and the tool is not run", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await direct(page, APPS).click();
    await expect(by(page, "open-error")).toBeVisible();
    await expect(by(page, "view")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await opNames(page)).toEqual(["McpAppOpen"]);
  });
});

test.describe("settings: a direct entry point whose connection changed since its list was read", () => {
  // The answer of the open carries another configHash than the list the button was drawn from.
  const changed = Object.fromEntries(Object.entries(mcpApps.open ?? {}).map(([k, v]) => [k, { ...(v as object), configHash: "cfg-changed" }]));
  test.use({ seed: { ...boardSeed, mcpApps: { ...mcpApps, open: changed } } });

  test("#261 E6: the open is told as stale, its session is closed and the tool is not run", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await direct(page, APPS).click();
    await expect(by(page, "open-error")).toHaveText("接続の設定が変わった。開き直す");
    await expect(by(page, "view")).toHaveCount(0);
    await expect.poll(async () => await opNames(page)).toEqual(["McpAppOpen", "McpAppClose"]);
    await page.waitForTimeout(500);
    const sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppOpen", "McpAppClose"]);
    expect(sent[1].variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
  });
});

test.describe("settings: MCP Apps without a sandbox origin", () => {
  test.use({ seed: { ...boardSeed, mcpApps: { ...mcpApps, sandboxUrl: "" } } });

  test("the settings button shows that the UI cannot be displayed here, and calls no tool", async ({ page }) => {
    await openCommon(page);
    await direct(page, APPS).click();
    await expect(by(page, "no-sandbox")).toBeVisible();
    await expect(by(page, "view")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);

    // The rest of the settings stays usable: the table is shown, a connection can be added and the button can be pressed again.
    await expect(page.getByTestId("mcp-tools-list")).toBeVisible();
    await expect(page.getByTestId("mcp-tools-add")).toBeEnabled();
    await expect(direct(page, APPS)).toBeEnabled();
    await expect(by(page, "view")).toHaveCount(0);
  });
});

test.describe("settings: MCP Apps against a center without the API", () => {
  test.use({ seed: boardSeed });

  test("no connection gets a settings button", async ({ page }) => {
    await openCommon(page, 0);
    await expect(page.getByTestId("mcp-tools-row")).toHaveCount(3);
    await expect(direct(page)).toHaveCount(0);
    await expect(by(page, "status")).toHaveCount(0);
    await expect(by(page, "tool")).toHaveCount(0);
  });

  test("listing in a session's settings says the center does not support it", async ({ page }) => {
    await openSession(page);
    await S.list(page, APPS);
    await expect(S.by(page, "status", APPS)).toHaveAttribute("data-kind", "absent");
    await expect(page.locator(`[data-testid="${S.P}-mcp-app-tool"]`)).toHaveCount(0);
  });
});

// #274: a synthetic settings App with a registration in it (list, form, waiting for the authorization, done). The declarations have the shape
// superbash 0.7.2 gives (the entry point and the start: a UI, visibility omitted; the steps: a UI, app-only; a command runner: no UI).
// The names are made up, nothing is registered and no secret is sent.
const FLOW_SETTINGS = "ui://fixture-flow/settings";
const FLOW_FORM = "ui://fixture-flow/enroll";
const flowTool = (name: string, uiResourceUri: string | null, visibility: string[], more: object = {}) => ({
  name, title: null, description: null, inputSchema: { type: "object" }, uiResourceUri, visibility, allowed: true, globalEntrypoint: false, ...more,
});
const FLOW_TOOLS = [
  flowTool("flow_settings", FLOW_SETTINGS, ["model", "app"], { globalEntrypoint: true }),
  flowTool("flow_start", FLOW_FORM, ["model", "app"]),
  flowTool("flow_submit", FLOW_FORM, ["app"]),
  flowTool("flow_status", FLOW_FORM, ["app"]),
  flowTool("flow_cancel", FLOW_FORM, ["app"]),
  flowTool("flow_run_command", null, ["model", "app"]),
];
const FLOW_HTML = "<!doctype html><html><head><meta charset='utf-8'></head><body><p id='state'>list</p><button id='start'>登録</button><button id='tool'>登録（道具）</button><button id='command'>command</button><button id='back'>一覧へ戻る</button>" +
  "<form id='form' hidden><h1 id='title'></h1><input id='account' value='synthetic-account'><button id='submit' type='button'>送信</button></form><script>" +
  "var n=1,p={};function rq(m,a){var id=n++;parent.postMessage({jsonrpc:'2.0',id:id,method:m,params:a},'*');return new Promise(function(r){p[id]=r})}" +
  "function call(t,a){return rq('tools/call',{name:t,arguments:a}).then(function(d){if(!d.result)throw new Error('refused');return d.result.structuredContent})}" +
  "function el(i){return document.getElementById(i)}function state(v){el('state').textContent=v}function bad(){state('error')}" +
  "addEventListener('message',function(e){var d=e.data;if(!d||d.jsonrpc!=='2.0')return;if(d.id!==undefined&&!d.method&&p[d.id]){p[d.id](d);delete p[d.id];return}" +
  "if(d.method==='ui/resource-teardown'&&d.id!==undefined)parent.postMessage({jsonrpc:'2.0',id:d.id,result:{}},'*')});" +
  "function poll(id){call('flow_status',{registrationId:id}).then(function(s){state(s.status)}).catch(bad)}" +
  "function form(uri){return rq('resources/read',{uri:uri}).then(function(d){" +
  "el('title').textContent=new DOMParser().parseFromString(d.result.contents[0].text,'text/html').title;el('form').hidden=false;state('form')})}" +
  "el('start').onclick=function(){form('" + FLOW_FORM + "?command=sample').catch(bad)};" +
  "el('tool').onclick=function(){call('flow_start',{command:'sample'}).then(function(s){return form(s.uri)}).catch(bad)};" +
  "el('back').onclick=function(){call('flow_cancel',{registrationId:'synthetic-1'}).then(function(){return call('flow_settings',{})}).then(function(){el('form').hidden=true;state('list again')}).catch(bad)};" +
  "el('submit').onclick=function(){call('flow_submit',{uri:'" + FLOW_FORM + "?command=sample',values:{account:el('account').value}}).then(function(s){state(s.status);setTimeout(function(){poll(s.registrationId)},300)}).catch(bad)};" +
  "el('command').onclick=function(){call('flow_run_command',{}).then(function(){state('ran')}).catch(bad)};" +
  "rq('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'fixture-flow',version:'0.0.1'},appCapabilities:{}}).then(function(){parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*');parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{height:260}},'*')});" +
  "</script></body></html>";
const flowOk = (structuredContent: object) => ({ status: "OK", result: { content: [], structuredContent, isError: false } });
const flowApps: NonNullable<Seed["mcpApps"]> = {
  sandboxUrl: SANDBOX_URL,
  tools: { [APPS]: { ...contract.tools.ok, tools: FLOW_TOOLS }, [PLAIN]: contract.tools.plainServer, broken: contract.tools.unreachable },
  open: { flow_settings: { ...contract.open.ok, tool: FLOW_TOOLS[0], resource: { uri: FLOW_SETTINGS, mimeType: "text/html;profile=mcp-app", html: FLOW_HTML, meta: null } } },
  call: {
    flow_settings: { status: "OK", result: { content: [{ type: "resource_link", uri: FLOW_FORM, name: "sample" }], structuredContent: {}, isError: false } },
    flow_cancel: flowOk({ registrationId: "synthetic-1", status: "cancelled" }),
    flow_start: flowOk({ uri: FLOW_FORM + "?command=sample" }),
    flow_submit: flowOk({ registrationId: "synthetic-1", status: "waiting" }),
    flow_status: flowOk({ registrationId: "synthetic-1", status: "completed" }),
    flow_run_command: flowOk({}),
  },
  read: { [FLOW_FORM + "?command=sample"]: { status: "OK", result: { contents: [{ uri: FLOW_FORM + "?command=sample", mimeType: "text/html;profile=mcp-app", text: "<title>合成の登録</title>" }] } } },
};

const calls = async (page: Page) => (await ops(page)).filter((o) => o.op === "McpAppCallTool").map((o) => [o.variables.name, o.variables.origin]);
const openFlow = async (page: Page) => {
  await serveSandbox(page);
  await openCommon(page);
  await direct(page, APPS).click();
  await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
  // The one run of the open has been answered: its links are known to the Host.
  await expect.poll(() => calls(page)).toEqual([["flow_settings", "USER"]]);
  await page.waitForTimeout(300);
};
const askedFor = (page: Page, tool: string) => expect(by(page, "ask")).toContainText("「" + tool + "」");

test.describe("#274: a registration inside the settings App", () => {
  test.use({ seed: { ...boardSeed, mcpApps: flowApps } });

  test("form, submit, status, cancel and back to the list run with no consent, all as origin VIEW", async ({ page }, testInfo) => {
    await openFlow(page);
    // Any consent that is ever drawn is counted, also one that leaves the screen at once.
    await page.evaluate(() => {
      const w = window as unknown as { asks274: number };
      w.asks274 = 0;
      new MutationObserver((ms) => {
        for (const m of ms) for (const n of m.addedNodes) if (n instanceof Element && (n.matches("[data-ask-id]") || n.querySelector("[data-ask-id]"))) w.asks274++;
      }).observe(document.body, { childList: true, subtree: true });
    });
    const v = view(page);
    await v.locator("#start").click();
    await expect(v.locator("#title")).toHaveText("合成の登録");
    await page.screenshot({ path: testInfo.outputPath("274-after-1-form.png") });
    await v.locator("#submit").click();
    await expect(v.locator("#state")).toHaveText("completed");
    await page.screenshot({ path: testInfo.outputPath("274-after-2-completed.png") });
    await v.locator("#back").click();
    await expect(v.locator("#state")).toHaveText("list again");
    expect(await page.evaluate(() => (window as unknown as { asks274: number }).asks274)).toBe(0);
    expect(await calls(page)).toEqual([["flow_settings", "USER"], ["flow_submit", "VIEW"], ["flow_status", "VIEW"], ["flow_cancel", "VIEW"], ["flow_settings", "VIEW"]]);
  });

  test("a tool the agent may call too, and a tool without a UI, are still asked for; a refusal calls nothing", async ({ page }, testInfo) => {
    await openFlow(page);
    const v = view(page);
    for (const [button, tool] of [["#tool", "flow_start"], ["#command", "flow_run_command"]] as const) {
      await v.locator(button).click();
      await askedFor(page, tool);
      if (tool === "flow_run_command") await page.screenshot({ path: testInfo.outputPath("274-after-3-command-still-asked.png") });
      await by(page, "ask-no").click();
      await expect(by(page, "ask")).toBeHidden();
    }
    expect(await calls(page)).toEqual([["flow_settings", "USER"]]);
  });

  test("the same App opened by hand in a session's settings still asks for its steps, also after the run", async ({ page }) => {
    await serveSandbox(page);
    await openSession(page);
    await S.list(page, APPS);
    await S.openOf(page, APPS, "flow_settings").click();
    await expect(S.by(page, "view")).toHaveAttribute("data-ready", "true");
    await S.by(page, "run").click();
    await expect(S.by(page, "run-note")).toHaveText("実行した");
    await S.view(page).locator("#start").click();
    await S.view(page).locator("#submit").click();
    await expect(S.by(page, "ask")).toContainText("「flow_submit」");
    expect(await calls(page)).toEqual([["flow_settings", "USER"]]);
  });
});

test.describe("#274: a server whose entry point links to no screen", () => {
  test.use({ seed: { ...boardSeed, mcpApps: { ...flowApps, call: { ...flowApps.call, flow_settings: flowOk({}) } } } });

  test("reading the form does not bind it: the submit is asked for", async ({ page }) => {
    await openFlow(page);
    await view(page).locator("#start").click();
    await expect(view(page).locator("#title")).toHaveText("合成の登録");
    await view(page).locator("#submit").click();
    await askedFor(page, "flow_submit");
    expect(await calls(page)).toEqual([["flow_settings", "USER"]]);
  });
});

// #269 (the last synthesis check, Board bb-4rmcxa): the canonical answers of superbash (the isolated b308806a binary), captured outside
// this repository, are given to the IPC fixture as they are. The files are only read and their digests are checked against the
// SHA256SUMS beside them. Runs only where BANTOU_CAPTURE_226 names the capture directory. Nothing is registered: the test stops at
// the first screen of the registration (no submit, no OAuth).
const CAPTURE = process.env.BANTOU_CAPTURE_226 ?? "";
type RawTool = { name: string; title?: string; description?: string; inputSchema?: unknown; _meta?: { ui?: { resourceUri?: string; visibility?: string[]; entrypoints?: { type?: string }[] } } };
const canonical = () => {
  const bytes = (rel: string) => readFileSync(path.join(CAPTURE, rel));
  const digests: Record<string, string> = {};
  for (const dir of ["refetch", "refetch-register"])
    for (const line of bytes(`${dir}/SHA256SUMS`).toString("utf8").split("\n")) {
      const m = /^([0-9a-f]{64})\s+(\S+)$/.exec(line.trim());
      if (!m) continue;
      const got = createHash("sha256").update(bytes(`${dir}/${m[2]}`)).digest("hex");
      if (got !== m[1]) throw new Error(`digest mismatch: ${dir}/${m[2]}`);
      digests[`${dir}/${m[2]}`] = got;
    }
  const text = (rel: string) => {
    if (!digests[rel]) throw new Error(`no digest for ${rel}`);
    return bytes(rel).toString("utf8");
  };
  const tools = (JSON.parse(text("refetch/tools-list.result.json")).tools as RawTool[]).map((t) => {
    const ui = t._meta?.ui ?? {};
    return {
      name: t.name,
      title: t.title ?? null,
      description: t.description ?? null,
      inputSchema: t.inputSchema ?? { type: "object" },
      uiResourceUri: ui.resourceUri ?? null,
      visibility: ui.visibility ?? ["model", "app"],
      allowed: true,
      globalEntrypoint: (ui.entrypoints ?? []).some((e) => e?.type === "global"),
    };
  });
  const settingsTool = tools.find((t) => t.name === "open_settings")!;
  const registerResult = JSON.parse(text("refetch-register/register_tool.github.result.json"));
  const readMeta = JSON.parse(text("refetch-register/register.github.read.meta.json")) as { uri: string; mimeType: string };
  const request = JSON.parse(text("refetch-register/register_tool.github.request.json")) as { name: string; arguments: Record<string, unknown> };
  const seed: NonNullable<Seed["mcpApps"]> = {
    sandboxUrl: SANDBOX_URL,
    tools: { [APPS]: { ...contract.tools.ok, serverName: "superbash", tools }, [PLAIN]: contract.tools.plainServer, broken: contract.tools.unreachable },
    open: {
      open_settings: {
        ...contract.open.ok,
        tool: settingsTool,
        resource: { uri: settingsTool.uiResourceUri, mimeType: "text/html;profile=mcp-app", html: text("refetch/settings.html"), meta: null },
      },
    },
    call: {
      open_settings: { status: "OK", result: JSON.parse(text("refetch/open_settings.result.real.json")) },
      register_tool: { status: "OK", result: registerResult },
    },
    read: { [readMeta.uri]: { status: "OK", result: { contents: [{ uri: readMeta.uri, mimeType: readMeta.mimeType, text: text("refetch-register/register.github.initial.html") }] } } },
  };
  return { seed, digests, request, uri: readMeta.uri, registerResult };
};
const CANON = CAPTURE ? canonical() : null;

test.describe("#269: the canonical superbash answers through the IPC fixture", () => {
  test.skip(!CANON, "BANTOU_CAPTURE_226 is not set");
  test.use({ seed: { ...boardSeed, mcpApps: CANON?.seed ?? mcpApps } });

  test("the settings View lists the commands, and the GitHub register button leads, after the consent, to the real first screen", async ({ page }, testInfo) => {
    const c = CANON!;
    expect(c.digests["refetch/settings.html"]).toBe("1d2b46f22b7a1500572c24a80ae00f05009519cf1982b65a1321bd22fb91062e");
    expect(c.digests["refetch/register.html"]).toBe("cf613709a06e8779bb5fb71c119b8a4e6ec78d6cbba8764211bef0e33fa41de8");
    expect(c.uri).toBe("ui://superbash/register?command=github");
    expect(c.registerResult.structuredContent.uri).toBe(c.uri);

    await serveSandbox(page);
    await openCommon(page);
    await expect(direct(page)).toHaveCount(1);
    await direct(page, APPS).click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(by(page, "view")).toHaveAttribute("data-tool", "open_settings");
    const v = view(page);
    await expect(v.locator("#settings")).toHaveAttribute("data-state", "list");
    await expect(v.locator("#settings-items tr")).toHaveCount(4);
    const row = v.locator('#settings-items tr[data-command="github"]');
    await expect(row).toHaveAttribute("data-credential-status", "unregistered");
    await expect(row.locator("button")).toHaveText("登録");
    // #269: the View got the theme of the screen in the standard host context and applied it to its document.
    const applied = await v.locator("html").evaluate((el) => ({ theme: el.getAttribute("data-theme"), bg: (el as HTMLElement).style.getPropertyValue("--color-background-primary") }));
    testInfo.annotations.push({ type: "269-applied", description: JSON.stringify(applied) });
    await page.screenshot({ path: testInfo.outputPath("269-1-settings-list.png") });

    await row.locator("button").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    expect((await ops(page)).filter((o) => o.variables.name === "register_tool")).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("269-2-register-consent.png") });
    await by(page, "ask-yes").click();

    // The real first screen: the title of the captured HTML, read through resources/read. Its submit button is shown and not pressed.
    await expect(v.locator("#register-view")).toBeVisible();
    await expect(v.locator("#screen h1")).toHaveText("GitHub App 接続");
    await expect(v.locator("#submit")).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: testInfo.outputPath("269-3-register-first-screen.png") });

    const sent = await ops(page);
    testInfo.annotations.push({ type: "269-ops", description: JSON.stringify(sent.map((o) => [o.op, o.variables.name ?? o.variables.uri ?? o.variables.toolName])) });
    expect(sent.map((o) => o.op)).toEqual(["McpAppOpen", "McpAppCallTool", "McpAppCallTool", "McpAppReadResource"]);
    expect(sent[1].variables).toMatchObject({ name: "open_settings", arguments: {}, origin: "USER" });
    expect(sent[2].variables).toMatchObject({ name: c.request.name, arguments: c.request.arguments, origin: "VIEW" });
    expect(sent[3].variables).toMatchObject({ uri: c.uri });
    expect(applied.theme).toBe("dark");
    expect(applied.bg).not.toBe("");
  });
});
