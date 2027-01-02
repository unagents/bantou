import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

// The extra MCP servers (`mcpServers`) and the external memory (`memory`) are written in the settings of the place that started
// the center (the desktop running it as its sidecar), values included (Bearer tokens too). The center-wide servers are edited in
// the 「MCPツール」 tab with a form per connection (Issue #260); a session's own servers and the memory stay JSON text in the form
// of Claude Code's mcp.json. How the center puts them into a session's --mcp-config is covered by packages/center's tests.

type Mock = {
  center: { enabled: boolean; remote?: { url: string; token?: string } };
  centerCommonSettings: Record<string, unknown>;
  centerCommonSettingsError: string | null;
  centerSettings: Record<string, Record<string, unknown>>;
  calls: { cmd: string; args?: Record<string, unknown> }[];
};

/** Run `fn(mock)` in the page. `fn` is serialized: it must not capture anything. */
const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;

const STDIO = { command: "npx", args: ["-y", "@example/tools-mcp"], env: { TOOLS_KEY: "stdio-secret-123" } };
/** What the add form saves for STDIO: a new entry gets its `type`. */
const STDIO_SAVED = { type: "stdio", ...STDIO };
const HTTP = { type: "http", url: "https://tools.example/mcp", headers: { Authorization: "Bearer http-secret-456" } };
const COORD = { type: "http", url: "http://127.0.0.1:7911/mcp", headers: { Authorization: "Bearer coord-secret-000" } };
const MEMORY = { type: "http", url: "https://memory.example/mcp", headers: { Authorization: "Bearer mem-secret-789" } };

const asText = (v: unknown) => JSON.stringify(v, null, 2);
const openCommon = async (page: Page) => {
  await page.getByTestId("open-center").click();
  await page.getByRole("tab", { name: "共通の設定", exact: true }).click();
  await expect(page.getByTestId("center-common-memory")).toBeVisible();
};
const mcpTab = async (page: Page) => {
  await page.getByRole("tab", { name: "MCPツール", exact: true }).click();
  // enabled once the saved settings are read from the center
  await expect(page.getByTestId("mcp-tools-add")).toBeEnabled();
};
const openMcp = async (page: Page) => {
  await page.getByTestId("open-center").click();
  await mcpTab(page);
};
const openSession = async (page: Page, name: string) => {
  await page.locator(`[data-testid=session-settings-open][data-name=${name}]`).click();
  await expect(page.getByTestId("settings-mcp-servers")).toBeVisible();
};
const saveAndClose = async (page: Page) => {
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
};
const closeDialog = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
};
const centerUpdates = (page: Page) =>
  mock(page, (m) =>
    m.calls
      .filter((c) => c.cmd === "session_update_settings" || (c.cmd === "center_call" && (c.args as { name: string }).name === "center_settings_update"))
      .map((c) => c.args),
  );

// --- the form of one connection (McpToolForm) ---
/** The <input> of a form field, whether the testid is on the input or on its wrapper. */
const field = (scope: Locator, id: string) => scope.locator(`input[data-testid=${id}], [data-testid=${id}] input`);
const addForm = (page: Page) => page.locator("[data-testid=mcp-tool-form][data-mode=add]");
const row = (page: Page, name: string) => page.locator(`[data-testid=mcp-tools-row][data-name=${name}]`);
const rowNames = (page: Page) => page.getByTestId("mcp-tools-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
const pickType = async (page: Page, form: Locator, label: string) => {
  await form.getByTestId("mcp-tool-type").click();
  await page.getByRole("option", { name: label, exact: true }).click();
};
const fillPairs = async (form: Locator, kind: "header" | "env", pairs: Record<string, string>) => {
  for (const [k, v] of Object.entries(pairs)) {
    await form.getByTestId(`mcp-tool-${kind}-add`).click();
    await field(form, `mcp-tool-${kind}-name`).last().fill(k);
    await field(form, `mcp-tool-${kind}-value`).last().fill(v);
  }
};
const addHttp = async (page: Page, name: string, def: { url: string; headers?: Record<string, string> }) => {
  await page.getByTestId("mcp-tools-add").click();
  const form = addForm(page);
  await field(form, "mcp-tool-name").fill(name);
  await field(form, "mcp-tool-url").fill(def.url);
  await fillPairs(form, "header", def.headers ?? {});
  await form.getByTestId("mcp-tool-save").click();
  await expect(form).toHaveCount(0);
};
const addStdio = async (page: Page, name: string, def: { command: string; args?: string[]; env?: Record<string, string> }) => {
  await page.getByTestId("mcp-tools-add").click();
  const form = addForm(page);
  await field(form, "mcp-tool-name").fill(name);
  await pickType(page, form, "STDIO");
  await field(form, "mcp-tool-command").fill(def.command);
  for (const a of def.args ?? []) {
    await form.getByTestId("mcp-tool-arg-add").click();
    await field(form, "mcp-tool-arg").last().fill(a);
  }
  await fillPairs(form, "env", def.env ?? {});
  await form.getByTestId("mcp-tool-save").click();
  await expect(form).toHaveCount(0);
};
/** Opens the settings of a saved connection below its row. */
const openRow = async (page: Page, name: string) => {
  await row(page, name).getByTestId("mcp-tools-row-toggle").click();
  const form = row(page, name).getByTestId("mcp-tool-form");
  await expect(form).toBeVisible();
  return form;
};

test.describe("settings: extra MCP servers and external memory (the desktop that started the center)", () => {
  test.use({ seed: boardSeed });

  test("center-wide: a stdio and a Bearer http connection are added with the form (each saved at once) and are there after reopening, values as written", async ({ page }) => {
    await page.goto("/");
    await openMcp(page);
    await expect(page.getByTestId("mcp-tools-empty")).toBeVisible();
    await addStdio(page, "tools", STDIO);
    await addHttp(page, "web", HTTP);
    // saved by the forms: the dialog's 保存 is not pressed
    expect(await mock(page, (m) => m.centerCommonSettings.mcpServers)).toEqual({ tools: STDIO_SAVED, web: HTTP });
    const sent = (await centerUpdates(page)).map((a) => (a as { arguments: { settings: Record<string, unknown> } }).arguments.settings);
    expect(sent).toHaveLength(2);
    for (const s of sent) expect(Object.keys(s)).toEqual(["mcpServers"]);
    // #265: the MCPツール tab has no common save button; on another tab it is there and nothing is left unsaved
    await expect(page.getByTestId("settings-save")).toHaveCount(0);
    await page.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(page.getByTestId("settings-save")).toBeDisabled();
    await closeDialog(page);

    await openMcp(page);
    expect(await rowNames(page)).toEqual(["tools", "web"]);
    const web = await openRow(page, "web");
    await expect(web).toHaveAttribute("data-mode", "edit");
    await expect(field(web, "mcp-tool-name")).toHaveValue("web");
    await expect(field(web, "mcp-tool-name")).toBeDisabled();
    await expect(field(web, "mcp-tool-url")).toHaveValue(HTTP.url);
    await expect(field(web, "mcp-tool-header-name")).toHaveValue("Authorization");
    await expect(field(web, "mcp-tool-header-value")).toHaveValue("Bearer http-secret-456");
    // one row open at a time
    const tools = await openRow(page, "tools");
    await expect(row(page, "web").getByTestId("mcp-tool-form")).toHaveCount(0);
    await expect(field(tools, "mcp-tool-command")).toHaveValue("npx");
    await expect(field(tools, "mcp-tool-arg")).toHaveCount(2);
    await expect(field(tools, "mcp-tool-arg").first()).toHaveValue("-y");
    await expect(field(tools, "mcp-tool-arg").last()).toHaveValue("@example/tools-mcp");
    await expect(field(tools, "mcp-tool-env-name")).toHaveValue("TOOLS_KEY");
    await expect(field(tools, "mcp-tool-env-value")).toHaveValue("stdio-secret-123");
    // #265: the MCPツール tab has no common save button; on another tab it is there and nothing is left unsaved
    await expect(page.getByTestId("settings-save")).toHaveCount(0);
    await page.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(page.getByTestId("settings-save")).toBeDisabled();
  });

  test("per session: stdio, Bearer http and the coordinator MCP server entry (type http, url, headers) are saved and are there after reopening", async ({ page }) => {
    await page.goto("/");
    await openSession(page, "careery");
    await page.getByTestId("settings-mcp-servers").fill(asText({ mcpServers: { tools: STDIO, web: HTTP, "bantou-coordinator": COORD } }));
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerSettings.careery?.mcpServers)).toEqual({ tools: STDIO, web: HTTP, "bantou-coordinator": COORD });
    await openSession(page, "careery");
    await expect.poll(async () => { try { return JSON.parse(await page.getByTestId("settings-mcp-servers").inputValue()); } catch { return undefined; } }).toEqual({ mcpServers: { tools: STDIO, web: HTTP, "bantou-coordinator": COORD } });
  });

  test("external memory with a Bearer header: center-wide and per session, saved and shown again; its own field, not in the server list", async ({ page }) => {
    await page.goto("/");
    await openCommon(page);
    await page.getByTestId("center-common-memory").fill(asText(MEMORY));
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerCommonSettings.memory)).toEqual(MEMORY);
    expect(await mock(page, (m) => m.centerCommonSettings.mcpServers)).toBeUndefined();
    await openCommon(page);
    await expect.poll(async () => { try { return JSON.parse(await page.getByTestId("center-common-memory").inputValue()); } catch { return undefined; } }).toEqual(MEMORY);
    // the MCP server list moved to the MCPツール tab, and the memory is not in it
    await expect(page.getByTestId("center-common-section-mcp-servers")).toHaveCount(0);
    await mcpTab(page);
    await expect(page.getByTestId("mcp-tools-empty")).toBeVisible();
    await expect(page.getByTestId("mcp-tools-row")).toHaveCount(0);
    await closeDialog(page);

    const own = { ...MEMORY, headers: { Authorization: "Bearer own-secret", "X-Agent-Id": "pm_careery" } };
    await openSession(page, "careery");
    // pasted as an mcp.json snippet with one server: taken as that server
    await page.getByTestId("settings-memory").fill(asText({ mcpServers: { memory: own } }));
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerSettings.careery?.memory)).toEqual(own);
    await openSession(page, "careery");
    await expect.poll(async () => { try { return JSON.parse(await page.getByTestId("settings-memory").inputValue()); } catch { return undefined; } }).toEqual(own);
  });

  test("editing a saved connection (a value) and adding one: each form sends only mcpServers and keeps the other settings; untouched items are not sent", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.centerCommonSettings = { instructions: "共通", mcpServers: { web: { type: "http", url: "https://tools.example/mcp", headers: { Authorization: "Bearer old-token" } } } };
      m.centerSettings.careery = { mcpServers: { web: null }, memory: { type: "http", url: "https://memory.example/mcp" } };
    });
    await openMcp(page);
    const web = await openRow(page, "web");
    await expect(field(web, "mcp-tool-header-value")).toHaveValue("Bearer old-token");
    await field(web, "mcp-tool-header-value").fill("Bearer new-token");
    await web.getByTestId("mcp-tool-save").click();
    // saved: the accordion closes
    await expect(row(page, "web").getByTestId("mcp-tool-form")).toHaveCount(0);
    await addStdio(page, "tools", STDIO);
    expect(await mock(page, (m) => m.centerCommonSettings)).toEqual({
      instructions: "共通",
      mcpServers: { tools: STDIO_SAVED, web: { type: "http", url: "https://tools.example/mcp", headers: { Authorization: "Bearer new-token" } } },
    });
    const common = (await centerUpdates(page)).map((a) => (a as { arguments: { settings: Record<string, unknown> } }).arguments.settings);
    expect(common).toHaveLength(2);
    for (const s of common) expect(Object.keys(s)).toEqual(["mcpServers"]);
    await closeDialog(page);

    await openSession(page, "careery");
    // the session's null (drops the center-wide server here) is shown and kept
    await expect.poll(async () => { try { return JSON.parse(await page.getByTestId("settings-mcp-servers").inputValue()); } catch { return undefined; } }).toEqual({ mcpServers: { web: null } });
    const mem = page.getByTestId("settings-memory");
    await mem.fill((await mem.inputValue()).replace('"url": "https://memory.example/mcp"', '"url": "https://memory.example/mcp",\n  "headers": { "Authorization": "Bearer added" }'));
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerSettings.careery)).toEqual({
      mcpServers: { web: null },
      memory: { type: "http", url: "https://memory.example/mcp", headers: { Authorization: "Bearer added" } },
    });
    const sess = (await centerUpdates(page)).filter((a) => (a as { name?: string }).name === "careery");
    expect(sess).toHaveLength(1);
    expect((sess[0] as { settings: Record<string, unknown> }).settings).not.toHaveProperty("mcpServers");
  });

  test("an item the form does not show (authAutoSubmitOrigins, docs/adr/0002) stays when that connection or another one is edited", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.centerCommonSettings = { mcpServers: { web: { type: "http", url: "https://tools.example/mcp", headers: { Authorization: "Bearer old-token" }, authAutoSubmitOrigins: ["https://provider.example"] } } };
    });
    const web = { type: "http", url: "https://tools.example/mcp", headers: { Authorization: "Bearer new-token" }, authAutoSubmitOrigins: ["https://provider.example"] };
    await openMcp(page);
    await field(await openRow(page, "web"), "mcp-tool-header-value").fill("Bearer new-token");
    await row(page, "web").getByTestId("mcp-tool-save").click();
    await expect(row(page, "web").getByTestId("mcp-tool-form")).toHaveCount(0);
    expect(await mock(page, (m) => m.centerCommonSettings.mcpServers)).toEqual({ web });
    await addStdio(page, "tools", STDIO);
    expect(await mock(page, (m) => m.centerCommonSettings.mcpServers)).toEqual({ web, tools: STDIO_SAVED });
  });

  test("empty-string arguments and names like __proto__ are saved as typed: the argument rows keep their count and order, only the remove button drops one", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.centerCommonSettings = { mcpServers: { keep: { command: "node", args: ["-e", "", "tail"] } } };
    });
    // compared as JSON text made in the page: a key named __proto__ must not pass through an object copy on the way to the test
    const saved = (name: string) =>
      page.evaluate((n) => JSON.stringify(((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.centerCommonSettings.mcpServers as Record<string, unknown>)[n]), name);
    await openMcp(page);
    // a saved empty-string argument stays when other values are edited
    let keep = await openRow(page, "keep");
    await expect(field(keep, "mcp-tool-arg")).toHaveCount(3);
    await expect(field(keep, "mcp-tool-arg").nth(1)).toHaveValue("");
    await field(keep, "mcp-tool-command").fill("bun");
    await keep.getByTestId("mcp-tool-env-add").click();
    await field(keep, "mcp-tool-env-name").last().fill("__proto__");
    await field(keep, "mcp-tool-env-value").last().fill("proto-value");
    await keep.getByTestId("mcp-tool-env-add").click();
    await field(keep, "mcp-tool-env-name").last().fill("constructor");
    await field(keep, "mcp-tool-env-value").last().fill("c-value");
    await keep.getByTestId("mcp-tool-save").click();
    await expect(row(page, "keep").getByTestId("mcp-tool-form")).toHaveCount(0);
    expect(await saved("keep")).toBe('{"command":"bun","args":["-e","","tail"],"env":{"__proto__":"proto-value","constructor":"c-value"}}');

    // shown again as saved; the remove button drops its row, and a row added and left empty is an empty-string argument
    keep = await openRow(page, "keep");
    await expect(field(keep, "mcp-tool-arg")).toHaveCount(3);
    await expect(field(keep, "mcp-tool-env-name")).toHaveCount(2);
    await expect(field(keep, "mcp-tool-env-name").first()).toHaveValue("__proto__");
    await expect(field(keep, "mcp-tool-env-value").first()).toHaveValue("proto-value");
    await keep.getByTestId("mcp-tool-arg-remove").nth(1).click();
    await keep.getByTestId("mcp-tool-arg-add").click();
    await expect(field(keep, "mcp-tool-arg")).toHaveCount(3);
    await keep.getByTestId("mcp-tool-save").click();
    await expect(row(page, "keep").getByTestId("mcp-tool-form")).toHaveCount(0);
    expect(await saved("keep")).toBe('{"command":"bun","args":["-e","tail",""],"env":{"__proto__":"proto-value","constructor":"c-value"}}');

    // the same for an HTTP header
    await addHttp(page, "web", { url: "https://p.example/mcp", headers: JSON.parse('{"__proto__":"h-value"}') as Record<string, string> });
    expect(await saved("web")).toBe('{"type":"http","url":"https://p.example/mcp","headers":{"__proto__":"h-value"}}');
    expect(await saved("keep")).toBe('{"command":"bun","args":["-e","tail",""],"env":{"__proto__":"proto-value","constructor":"c-value"}}');
  });

  test("the old memory setting ({ url, token, agentId }) shows as an MCP server entry with its Bearer header, and stays when saving", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.centerCommonSettings = { memory: { url: "http://mem.local:3000/mcp", token: "OLD-TOKEN", agentId: "pm_1" } };
    });
    await openCommon(page);
    const migrated = { type: "http", url: "http://mem.local:3000/mcp", headers: { Authorization: "Bearer OLD-TOKEN", "X-Agent-Id": "pm_1" } };
    await expect.poll(async () => { try { return JSON.parse(await page.getByTestId("center-common-memory").inputValue()); } catch { return undefined; } }).toEqual(migrated);
    await page.getByTestId("center-common-instructions").fill("共通");
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerCommonSettings)).toEqual({ memory: migrated, instructions: "共通" });
  });

  test("a wrong memory value is shown as a problem; pressing save keeps the dialog open on 共通の設定 and sends nothing", async ({ page }) => {
    await page.goto("/");
    await openCommon(page);
    await page.getByTestId("center-common-memory").fill('"just a string"');
    await expect(page.getByTestId("center-common-problem")).toContainText("外部記憶");
    // The center view's save stays pressable with an input error: it switches to the field's tab and does not save.
    const save = page.locator('[data-testid=settings-dialog][data-view=center] [data-testid=settings-save]');
    await page.getByRole("tab", { name: "状態" }).click();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByRole("tab", { name: "共通の設定" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("center-common-problem")).toContainText("外部記憶");
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    expect(await centerUpdates(page)).toEqual([]);
  });

  test("the add form names what is wrong (name, reserved name, taken name, missing URL / command) and sends nothing; cancel closes it", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.centerCommonSettings = { mcpServers: { web: { type: "http", url: "https://tools.example/mcp" } } };
    });
    await openMcp(page);
    await page.getByTestId("mcp-tools-add").click();
    const form = addForm(page);
    const err = form.getByTestId("mcp-tool-error");
    const save = form.getByTestId("mcp-tool-save");
    await save.click();
    await expect(err).toContainText("接続名を入力する");
    await field(form, "mcp-tool-name").fill("bad name!");
    await save.click();
    await expect(err).toContainText("英数字");
    await field(form, "mcp-tool-name").fill("memory");
    await save.click();
    await expect(err).toContainText("予約名");
    await field(form, "mcp-tool-name").fill("web");
    await save.click();
    await expect(err).toContainText("既に登録されている");
    await field(form, "mcp-tool-name").fill("my-mcp_2");
    await save.click();
    await expect(err).toContainText("URL を入力する");
    await pickType(page, form, "STDIO");
    await expect(field(form, "mcp-tool-url")).toHaveCount(0);
    await save.click();
    await expect(err).toContainText("コマンドを入力する");
    await expect(form).toBeVisible();
    expect(await centerUpdates(page)).toEqual([]);
    await form.getByTestId("mcp-tool-cancel").click();
    await expect(form).toHaveCount(0);
    expect(await rowNames(page)).toEqual(["web"]);
    expect(await mock(page, (m) => m.centerCommonSettings)).toEqual({ mcpServers: { web: { type: "http", url: "https://tools.example/mcp" } } });
  });

  test("a failed save keeps the form open with the error and what was typed; saving again after that works", async ({ page }) => {
    await page.goto("/");
    await openMcp(page);
    await mock(page, (m) => {
      m.centerCommonSettingsError = "center is down";
    });
    await page.getByTestId("mcp-tools-add").click();
    const form = addForm(page);
    await field(form, "mcp-tool-name").fill("web");
    await field(form, "mcp-tool-url").fill(HTTP.url);
    await form.getByTestId("mcp-tool-save").click();
    await expect(form.getByTestId("mcp-tool-error")).toContainText("保存できない");
    await expect(form.getByTestId("mcp-tool-error")).toContainText("center is down");
    await expect(form).toBeVisible();
    await expect(field(form, "mcp-tool-url")).toHaveValue(HTTP.url);
    await expect(page.getByTestId("mcp-tools-row")).toHaveCount(0);
    await mock(page, (m) => {
      m.centerCommonSettingsError = null;
    });
    await form.getByTestId("mcp-tool-save").click();
    await expect(form).toHaveCount(0);
    expect(await rowNames(page)).toEqual(["web"]);
    expect(await mock(page, (m) => m.centerCommonSettings.mcpServers)).toEqual({ web: { type: "http", url: HTTP.url } });
  });
});

test.describe("settings: a desktop connected to another host's center", () => {
  test.use({ seed: boardSeed });

  test("shows the MCP connections (MCPツール tab) and the memory field (center-wide and per session) and saves them like the own sidecar", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = false;
      m.center.remote = { url: "http://other-host:7910/mcp", token: "tok-other-0123456" };
      m.centerCommonSettings = { mcpServers: { web: { type: "http", url: "https://x/mcp", headers: { Authorization: "Bearer SHOWN-1" } } } };
    });
    await openCommon(page);
    for (const id of ["center-common-section-memory", "center-common-memory"]) await expect(page.getByTestId(id)).toBeVisible();
    await expect(page.getByTestId("center-common-section-mcp-servers")).toHaveCount(0);
    await mcpTab(page);
    expect(await rowNames(page)).toEqual(["web"]);
    const web = await openRow(page, "web");
    await expect(field(web, "mcp-tool-url")).toHaveValue("https://x/mcp");
    await expect(field(web, "mcp-tool-header-value")).toHaveValue("Bearer SHOWN-1");
    await addStdio(page, "tools", STDIO);
    // the memory is saved with the dialog's 保存; the connection added above stays
    await page.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await page.getByTestId("center-common-memory").fill(asText(MEMORY));
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerCommonSettings)).toEqual({
      mcpServers: { web: { type: "http", url: "https://x/mcp", headers: { Authorization: "Bearer SHOWN-1" } }, tools: STDIO_SAVED },
      memory: MEMORY,
    });
    await openSession(page, "careery");
    await expect(page.getByTestId("settings-memory")).toBeVisible();
    await page.getByTestId("settings-mcp-servers").fill(asText({ mcpServers: { web: HTTP } }));
    await saveAndClose(page);
    expect(await mock(page, (m) => m.centerSettings.careery?.mcpServers)).toEqual({ web: HTTP });
  });
});
