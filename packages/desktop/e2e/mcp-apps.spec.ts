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
  await expect(page.getByTestId("center-common-mcp-apps")).toBeVisible();
  await expect(by(page, "status")).toHaveCount(3);
  const sent = await ops(page);
  expect(sent.map((o) => o.op)).toEqual(Array(reads).fill("McpAppTools"));
  expect(sent.map((o) => (o.variables.target as { name: string }).name).sort()).toEqual(reads ? [APPS, PLAIN, "broken"].sort() : []);
  await mock(page, (m) => {
    m.mcpAppOps.length = 0;
  });
};
/** #261: the button of a connection's row in the MCPツール list, shown only where the server declares a direct entry point. */
const direct = (page: Page, name?: string) => page.locator(`[data-testid="mcp-tools-direct-open"]${name ? `[data-name="${name}"]` : ""}`);
const P = "center-common";
const by = (page: Page, id: string, name?: string) => page.locator(`[data-testid="${P}-mcp-app-${id}"]${name ? `[data-name="${name}"]` : ""}`);
/** The "open" button of one tool. */
const openOf = (page: Page, name: string, tool: string) => by(page, "open", name).and(page.locator(`[data-tool="${tool}"]`));
const list = async (page: Page, name: string) => {
  await by(page, "list", name).click();
  await expect(by(page, "status", name)).toBeVisible();
};
/** The View: the document the proxy wrote into its inner iframe. */
const view = (page: Page) => page.frameLocator(`[data-testid="${P}-mcp-app-frame"]`).frameLocator("iframe");

test.describe("settings: MCP Apps of the saved connections", () => {
  test.use({ seed: { ...boardSeed, mcpApps } });

  test("showing the tab reads the tools of each connection and calls none; listing again shows the tools and offers the UI only where there is one", async ({ page }) => {
    // openCommon checks the read of the tab (one McpAppTools per connection, nothing else); after it nothing more is asked until a press.
    await openCommon(page);
    await page.waitForTimeout(300);
    expect(await opNames(page)).toEqual([]);
    await list(page, APPS);
    await expect(by(page, "status", APPS)).toHaveAttribute("data-kind", "ok");
    const tools = page.locator(`[data-testid="${P}-mcp-app-tool"][data-name="${APPS}"]`);
    await expect(tools).toHaveCount((contract.tools.ok.tools as unknown[]).length);
    await expect(tools.and(page.locator('[data-tool="show_counter"]'))).toHaveAttribute("data-kind", "ui");
    // "open" is offered exactly for the tools shown as having a UI.
    await expect(openOf(page, APPS, "show_counter")).toHaveCount(1);
    const withUi = await tools.and(page.locator('[data-kind="ui"]')).evaluateAll((els) => els.map((e) => e.getAttribute("data-tool")));
    expect(await by(page, "open", APPS).evaluateAll((els) => els.map((e) => e.getAttribute("data-tool")))).toEqual(withUi);
    expect(withUi.length).toBeLessThan((contract.tools.ok.tools as unknown[]).length);

    await list(page, PLAIN);
    await expect(by(page, "status", PLAIN)).toHaveAttribute("data-kind", "ok");
    await expect(page.locator(`[data-testid="${P}-mcp-app-tool"][data-name="${PLAIN}"]`)).toHaveCount(1);
    await expect(by(page, "open", PLAIN)).toHaveCount(0);

    await list(page, "broken");
    await expect(by(page, "status", "broken")).not.toHaveAttribute("data-kind", "ok");
    await expect(page.locator(`[data-testid="${P}-mcp-app-tool"][data-name="broken"]`)).toHaveCount(0);

    await expect.poll(async () => (await opNames(page)).length).toBe(3);
    const sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppTools", "McpAppTools"]);
    expect(sent.map((o) => (o.variables.target as { name: string }).name)).toEqual([APPS, PLAIN, "broken"]);
  });

  test("open shows the UI in the sandbox without calling a tool; run, the View's tool call and its link each need the user", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    const panel = by(page, "view");
    await expect(panel).toHaveAttribute("data-ready", "true");
    await expect(panel).toHaveAttribute("data-tool", "show_counter");
    await expect(view(page).locator("#v")).toHaveText("-");
    // Listing and opening called no tool.
    expect(await opNames(page)).toEqual(["McpAppTools", "McpAppOpen"]);
    expect((await ops(page))[1].variables.toolName).toBe("show_counter");

    // Run (the user): origin USER, the result reaches the View.
    await by(page, "args").fill('{"label":"a"}');
    await by(page, "run").click();
    await expect(view(page).locator("#v")).toHaveText("0");
    await expect(by(page, "run-note")).toHaveText("実行した");
    let sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppOpen", "McpAppCallTool"]);
    expect(sent[2].variables).toMatchObject({ appSessionId: contract.connection.appSessionId, name: "show_counter", arguments: { label: "a" }, origin: "USER" });

    // The View asks for a tool: nothing is sent before the user answers, and a refusal sends nothing.
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await expect(by(page, "ask-detail")).toContainText('"by": 1');
    expect(await opNames(page)).toHaveLength(3);
    await by(page, "ask-no").click();
    await expect(by(page, "ask")).toBeHidden();
    await expect(view(page).locator("#v")).toHaveText("0");
    expect(await opNames(page)).toHaveLength(3);

    // Allowed: origin VIEW, the result goes back to the View.
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await by(page, "ask-yes").click();
    await expect(view(page).locator("#v")).toHaveText("1");
    sent = await ops(page);
    expect(sent).toHaveLength(4);
    expect(sent[3]).toMatchObject({ op: "McpAppCallTool", variables: { name: "increment", arguments: { by: 1 }, origin: "VIEW" } });

    // A link of the View: shown to the user first, opened outside only after the consent.
    await view(page).locator("#link").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "link");
    await expect(by(page, "ask-detail")).toHaveText("https://example.com/");
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
    await by(page, "ask-yes").click();
    await expect.poll(() => mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(true);

    // Close: the app session is closed at the center, the iframe is gone.
    await by(page, "close").click();
    await expect(panel).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    sent = await ops(page);
    expect(sent.at(-1)!.variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
    expect(sent.filter((o) => o.op === "McpAppCallTool")).toHaveLength(2);
  });

  test("two requests of the View at once: the one shown stays, the answer goes to the one shown, the next is asked after it", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");

    // The first request is shown; the second arrives while it is shown and must not replace it.
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    const first = await by(page, "ask").getAttribute("data-ask-id");
    expect(first).toBeTruthy();
    await view(page).locator("#link").click();
    await page.waitForTimeout(300);
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await expect(by(page, "ask")).toHaveAttribute("data-ask-id", first!);
    await expect(by(page, "ask-detail")).toContainText('"by": 1');
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);

    // The consent goes to the request that was shown: the tool is called, the link is not opened.
    await by(page, "ask-yes").click();
    await expect.poll(async () => (await ops(page)).filter((o) => o.op === "McpAppCallTool").length).toBe(1);
    const call = (await ops(page)).find((o) => o.op === "McpAppCallTool")!;
    expect(call.variables).toMatchObject({ name: "increment", arguments: { by: 1 }, origin: "VIEW" });
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);

    // The waiting request is asked next, as a request of its own; a refusal opens nothing.
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "link");
    await expect(by(page, "ask")).not.toHaveAttribute("data-ask-id", first!);
    await expect(by(page, "ask-detail")).toHaveText("https://example.com/");
    await by(page, "ask-no").click();
    await expect(by(page, "ask")).toBeHidden();
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toHaveLength(1);
  });

  test("closing refuses the request shown and the ones waiting", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await view(page).locator("#link").click();
    await page.waitForTimeout(300);

    await by(page, "close").click();
    await expect(by(page, "view")).toHaveCount(0);
    await expect(by(page, "ask")).toBeHidden();
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);
    expect(await mock(page, (m) => JSON.stringify(m.calls).includes("https://example.com/"))).toBe(false);
  });

  test("#268: the consent is drawn above the View; when the View's request ends it leaves the screen, and nothing is called for it", async ({ page }, testInfo) => {
    await serveSandbox(page);
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");

    // The View asks for a tool: the consent is in sight, above the View, in the same settings modal.
    await view(page).locator("#inc").click();
    await expect(by(page, "ask")).toHaveAttribute("data-kind", "tool");
    await expect(by(page, "ask")).toBeInViewport();
    await expect(page.getByTestId("mcp-tools-list")).toBeVisible();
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
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");

    // Close and open in the same task: the open starts before the close has finished.
    await page.evaluate(
      ([closeSel, openSel]) => {
        (document.querySelector(closeSel) as HTMLElement).click();
        (document.querySelector(openSel) as HTMLElement).click();
      },
      [`[data-testid="${P}-mcp-app-close"]`, `[data-testid="${P}-mcp-app-open"][data-name="${APPS}"][data-tool="show_counter"]`],
    );
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppOpen").length).toBe(2);
    await expect(by(page, "view")).toHaveCount(1);
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(by(page, "view")).toHaveAttribute("data-tool", "show_counter");
    await expect(view(page).locator("#v")).toHaveText("-");

    // The old close does not take the new View away afterwards, and it reached the center once, before the second open.
    await page.waitForTimeout(500);
    await expect(by(page, "view")).toHaveCount(1);
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    const sent = await ops(page);
    expect(sent.map((o) => o.op)).toEqual(["McpAppTools", "McpAppOpen", "McpAppClose", "McpAppOpen"]);
    expect(sent[2].variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
  });

  test("a run answered after its View was closed and opened again leaves the new View alone", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");

    // The run's answer is held back; the View is closed and opened again before it arrives.
    await mock(page, (m) => {
      m.mcpAppDelayMs = { McpAppCallTool: 1500 };
    });
    await by(page, "run").click();
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppCallTool").length).toBe(1);
    await by(page, "close").click();
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppOpen").length).toBe(2);

    // The late answer of the old run writes nothing into the new View: no note, nothing running, the value untouched.
    await page.waitForTimeout(2000);
    await expect(by(page, "run-note")).toHaveText("");
    await expect(by(page, "cancel")).toHaveCount(0);
    await expect(by(page, "run")).toBeEnabled();
    await expect(view(page).locator("#v")).toHaveText("-");

    // The new View runs on its own.
    await mock(page, (m) => {
      m.mcpAppDelayMs = {};
    });
    await by(page, "run").click();
    await expect(by(page, "run-note")).toHaveText("実行した");
    await expect(view(page).locator("#v")).toHaveText("0");
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toHaveLength(2);
  });

  test("opening while a slow close is still answered waits for it, then shows the new View once", async ({ page }) => {
    await serveSandbox(page);
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");

    await mock(page, (m) => {
      m.mcpAppDelayMs = { McpAppClose: 1200 };
    });
    await by(page, "close").click();
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
    await expect(view(page).locator("#v")).toHaveText("-");

    // After the slow close has been answered the new View is still there, and the center saw one close, before the second open.
    await page.waitForTimeout(1500);
    await expect(by(page, "view")).toHaveCount(1);
    await expect(by(page, "view")).toHaveAttribute("data-ready", "true");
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

    // The run by hand is as before: one more call per press.
    await by(page, "run").click();
    await expect.poll(async () => (await opNames(page)).filter((o) => o === "McpAppCallTool").length).toBe(2);

    await by(page, "close").click();
    await expect(by(page, "view")).toHaveCount(0);
    await expect.poll(async () => (await opNames(page)).at(-1)).toBe("McpAppClose");
    sent = await ops(page);
    expect(sent.at(-1)!.variables).toMatchObject({ appSessionId: contract.connection.appSessionId });
    expect(sent.filter((o) => o.op === "McpAppOpen")).toHaveLength(1);
    expect(sent.filter((o) => o.op === "McpAppCallTool")).toHaveLength(2);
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

  test("open shows that the UI cannot be displayed here, and calls no tool", async ({ page }) => {
    await openCommon(page);
    await list(page, APPS);
    await openOf(page, APPS, "show_counter").click();
    await expect(by(page, "no-sandbox")).toBeVisible();
    await expect(by(page, "view")).toHaveCount(0);
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);

    // The rest of the settings stays usable: another connection can be listed and the servers field can be edited.
    await list(page, PLAIN);
    await expect(by(page, "status", PLAIN)).toHaveAttribute("data-kind", "ok");
    await expect(page.getByTestId("mcp-tools-add")).toBeEnabled();
    await expect(by(page, "view")).toHaveCount(0);
    expect((await opNames(page)).filter((o) => o === "McpAppCallTool")).toEqual([]);
  });
});

test.describe("settings: MCP Apps against a center without the API", () => {
  test.use({ seed: boardSeed });

  test("listing says the center does not support it", async ({ page }) => {
    await openCommon(page, 0);
    await expect(direct(page)).toHaveCount(0);
    await list(page, APPS);
    await expect(by(page, "status", APPS)).toHaveAttribute("data-kind", "absent");
    await expect(page.locator(`[data-testid="${P}-mcp-app-tool"]`)).toHaveCount(0);
  });
});
