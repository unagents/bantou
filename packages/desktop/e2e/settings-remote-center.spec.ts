import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { center: Record<string, unknown> };

/** Run `fn(mock)` in the page. `fn` is serialized: it must not capture anything. */
const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) =>
      new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;

/** Open the center view (header's "center") on the tab named `name`. */
async function openCenterTab(page: Page, name: "状態" | "この PC の center" | "共通の設定") {
  await page.getByTestId("open-center").click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg).toHaveAttribute("data-view", "center");
  await dlg.getByRole("tab", { name, exact: true }).click();
  return dlg;
}

/** Parts that belong to this PC's own (sidecar) center, by where they live. */
/** 接続 (header's "接続"): the switch. */
const SIDECAR_CONNECT = ["center-enabled"];
/** center view, 「この PC の center」 tab. */
const SIDECAR_LOCAL = [
  "center-own-section",
  "center-port",
  "center-bind",
  "center-token",
  "center-token-regenerate",
  "center-snippet",
  "center-claude-path",
  "center-workspace",
  "center-ip-banner",
];
/** center view, 「状態」 tab. */
const SIDECAR_STATUS = ["center-status-section", "center-state", "center-logs", "center-restart-count"];
const SIDECAR_ONLY = [...SIDECAR_CONNECT, ...SIDECAR_LOCAL, ...SIDECAR_STATUS];

/** Parts that edit the connected center (own or remote alike). */
const CONNECTED_CENTER = [
  "center-common-section",
  "center-common-section-instructions",
  "center-common-section-output-style",
];

test.describe("settings dialog: sidecar OFF + remote connection", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = false;
      m.center.remote = { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" };
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
  });

  test("the sidecar-only parts are not shown; the connected center's settings and the connection are", async ({ page }) => {
    const dlg = page.getByTestId("settings-dialog");
    // 接続: no sidecar part; the connection (URL, token) and the way back to the sidecar stay
    for (const id of SIDECAR_ONLY) await expect(dlg.getByTestId(id)).toHaveCount(0);
    await expect(dlg.getByTestId("center-remote-section")).toBeVisible();
    await expect(dlg.getByTestId("center-remote-current")).toContainText("http://mac200:7910/mcp");
    await expect(dlg.getByTestId("center-remote-only-hint")).toBeVisible();
    await expect(dlg.getByTestId("settings-save")).toBeDisabled();
    // center view, 共通の設定: the connected center's settings
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    await openCenterTab(page, "共通の設定");
    await expect(page.getByTestId("center-common-instructions")).toBeEnabled();
    for (const id of CONNECTED_CENTER) await expect(dlg.getByTestId(id)).toBeVisible();
    // Reference folders belong to the connected center; remote paths are typed, never picked on this PC.
    await expect(dlg.getByTestId("center-common-section-add-dirs")).toBeVisible();
    await expect(dlg.getByTestId("center-common-add-dir-add")).toHaveText("パスを入力して追加");
    // memory / mcpServers are center-wide settings kept on the center's host: shown and saved on every screen, remote included
    for (const id of ["center-common-section-memory", "center-common-memory"]) await expect(dlg.getByTestId(id)).toBeVisible();
    // the center-wide MCP connections have their own tab, remote included
    await expect(dlg.getByTestId("center-common-section-mcp-servers")).toHaveCount(0);
    await dlg.getByRole("tab", { name: "MCPツール", exact: true }).click();
    await expect(dlg.getByTestId("mcp-tools-add")).toBeEnabled();
    // with no sidecar there is no 「この PC の center」 tab, and the own center's fields are not there
    await expect(dlg.getByRole("tab", { name: "この PC の center", exact: true })).toHaveCount(0);
    for (const id of SIDECAR_LOCAL) await expect(dlg.getByTestId(id)).toHaveCount(0);
    await dlg.getByRole("tab", { name: "状態", exact: true }).click();
    for (const id of SIDECAR_STATUS) await expect(dlg.getByTestId(id)).toHaveCount(0);
  });

  test("the common settings are edited and saved to the connected center as before", async ({ page }) => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await openCenterTab(page, "共通の設定");
    await expect(page.getByTestId("center-common-instructions")).toBeEnabled();
    await page.getByTestId("center-common-instructions").fill("remote 側の共通指示");
    await page.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await openCenterTab(page, "共通の設定");
    await expect(page.getByTestId("center-common-instructions")).toHaveValue("remote 側の共通指示");
  });

  test("the start button turns the center on and keeps the remote; the click can be undone with the switch", async ({ page }) => {
    await expect(page.getByTestId("center-enabled")).toHaveCount(0);
    await expect(page.getByTestId("settings-save")).toBeDisabled();
    await page.getByTestId("center-start-sidecar").click();
    // the switch shows (undo), the remote section gives way (the sidecar's own settings live in the center view)
    await expect(page.getByTestId("center-enabled")).toBeChecked();
    await expect(page.getByTestId("settings-save")).toBeEnabled();
    await page.getByTestId("center-enabled").click();
    await expect(page.getByTestId("center-start-sidecar")).toBeVisible();
    await expect(page.getByTestId("center-remote-current")).toContainText("http://mac200:7910/mcp");
    await expect(page.getByTestId("settings-save")).toBeDisabled();
    // start and save: enabled is sent and the remote is kept as saved
    await page.getByTestId("center-start-sidecar").click();
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    const call = await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "center_set_settings").slice(-1)[0]);
    expect(call?.args).toMatchObject({ settings: { enabled: true, remote: { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" } } });
    expect(await mock(page, (m) => m.center)).toMatchObject({ enabled: true, remote: { url: "http://mac200:7910/mcp" } });
    // the saved state is now "on": the sidecar parts show as before
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-enabled")).toBeChecked();
    await expect(page.getByTestId("center-start-sidecar")).toHaveCount(0);
    // the own center's port is in the center view's 「この PC の center」 tab
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await openCenterTab(page, "この PC の center");
    await expect(page.getByTestId("center-port")).toBeVisible();
  });

  test("clearing the remote removes it (the start button stays until saved; then nothing is connected and the switch is back)", async ({ page }) => {
    await page.getByTestId("center-remote-clear").click();
    await expect(page.getByTestId("center-remote-current")).toBeHidden();
    await expect(page.getByTestId("center-enabled")).toHaveCount(0);
    await expect(page.getByTestId("center-start-sidecar")).toBeVisible();
    await expect(page.getByTestId("settings-save")).toBeEnabled();
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    expect(await mock(page, (m) => m.center)).not.toHaveProperty("remote");
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-enabled")).toBeVisible();
    await expect(page.getByTestId("center-enabled")).not.toBeChecked();
    await expect(page.getByTestId("center-start-sidecar")).toHaveCount(0);
    // the own center is off: the center view's 状態 tab has no state of it
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await openCenterTab(page, "状態");
    await expect(page.getByTestId("center-state")).toHaveCount(0);
  });

  test("the center dialog shows the connection as remote and the server list of the connected center", async ({ page }) => {
    await page.keyboard.press("Escape");
    await page.getByTestId("open-center").click();
    await expect(page.getByTestId("center-conn-url")).toContainText("http://mac200:7910/mcp");
    await expect(page.getByTestId("center-conn-url")).toContainText("remote");
    await expect(page.getByTestId("center-servers")).toBeVisible();
    await expect(page.getByTestId("center-server-row").first()).toBeVisible();
  });
});

test.describe("settings dialog: sidecar ON", () => {
  test("the sidecar parts show as before, together with the connected center's settings", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = true;
      m.center.remote = { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" };
    });
    await page.getByTestId("open-settings").click();
    const dlg = page.getByTestId("settings-dialog");
    // 接続: the switch; a saved remote is not used while the sidecar is on, and not shown
    await expect(dlg.getByTestId("center-enabled")).toBeChecked();
    await expect(dlg.getByTestId("center-remote-section")).toHaveCount(0);
    await expect(dlg.getByTestId("center-remote-only-hint")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    // center view: the own center's fields, its state, and the connected center's settings, each on its tab
    await openCenterTab(page, "この PC の center");
    for (const id of ["center-own-section", "center-port", "center-bind", "center-token", "center-snippet", "center-claude-path", "center-workspace"]) {
      await expect(dlg.getByTestId(id).first()).toBeVisible();
    }
    await dlg.getByRole("tab", { name: "状態", exact: true }).click();
    for (const id of ["center-status-section", "center-state"]) await expect(dlg.getByTestId(id)).toBeVisible();
    await dlg.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(dlg.getByTestId("center-common-instructions")).toBeEnabled();
    for (const id of CONNECTED_CENTER) await expect(dlg.getByTestId(id)).toBeVisible();
    await expect(dlg.getByTestId("center-common-section-add-dirs")).toBeVisible();
  });

  test("off with no remote (nothing connected yet) keeps the switch and the state", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-enabled")).toBeVisible();
    await expect(page.getByTestId("center-enabled")).not.toBeChecked();
    await expect(page.getByTestId("center-server-host")).toBeVisible();
    await expect(page.getByTestId("center-remote-only-hint")).toHaveCount(0);
    // the own center is off: the center view's 状態 tab has no state of it
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await openCenterTab(page, "状態");
    await expect(page.getByTestId("center-state")).toHaveCount(0);
  });
});

// Reference folders (addDirs) belong to the connected center: picked for the own sidecar, typed for remote centers.
// "OFF" below = sidecar OFF + remote connection; "ON" = the sidecar on (boardSeed: enabled).
type FolderMock = {
  center: Record<string, unknown>;
  centerSettings: Record<string, Record<string, unknown>>;
  centerCommonSettings: Record<string, unknown>;
  calls: { cmd: string; args?: Record<string, unknown> }[];
};
const folderMock = <T>(page: Page, fn: (m: FolderMock) => T) =>
  page.evaluate(
    (src) =>
      new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: FolderMock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;
const goRemote = (page: Page) =>
  folderMock(page, (m) => {
    m.center.enabled = false;
    m.center.remote = { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" };
  });
const gear = (page: Page) => page.locator('[data-testid=session-settings-open][data-name="careery"]');

test.describe("reference folders: local and remote centers", () => {
  test.use({ seed: boardSeed });

  test("project settings (gear), sidecar ON: the folders show", async ({ page }) => {
    await page.goto("/");
    await folderMock(page, (m) => {
      m.centerSettings.careery = { addDirs: ["/srv/docs"] };
    });
    await gear(page).click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-section-instructions")).toBeVisible();
    await expect(dlg.getByTestId("settings-section-add-dirs")).toBeVisible();
    await expect(dlg.getByTestId("settings-add-dir").first()).toHaveValue("/srv/docs");
  });

  test("project settings (gear), remote: edit, add, remove and persist reference folders without a local picker", async ({ page }) => {
    await page.goto("/");
    await folderMock(page, (m) => {
      m.centerSettings.careery = { addDirs: ["/srv/docs", "/srv/more"] };
    });
    await goRemote(page);
    await gear(page).click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-section-add-dirs")).toBeVisible();
    await expect(dlg.getByTestId("settings-add-dir").first()).not.toHaveAttribute("readonly", "");
    await expect(dlg.getByTestId("settings-add-dir-row-pick")).toHaveCount(0);
    for (const id of ["settings-mcp-servers", "settings-memory"]) await expect(dlg.getByTestId(id)).toBeVisible();
    await dlg.getByTestId("settings-add-dir").first().fill("/srv/changed");
    await dlg.getByTestId("settings-add-dir-remove").nth(1).click();
    await dlg.getByTestId("settings-add-dir-add").click();
    await dlg.getByTestId("settings-add-dir").nth(1).fill("/srv/new folder");
    await dlg.getByTestId("settings-instructions").fill("remote の session の指示");
    await dlg.getByTestId("settings-save").click();
    await expect(dlg).toBeHidden();
    const call = await folderMock(page, (m) => m.calls.find((c) => c.cmd === "session_update_settings"));
    expect(call?.args).toMatchObject({ name: "careery", settings: { addDirs: ["/srv/changed", "/srv/new folder"] } });
    expect(await folderMock(page, (m) => m.centerSettings.careery)).toEqual({
      addDirs: ["/srv/changed", "/srv/new folder"], instructions: "remote の session の指示",
    });
    await gear(page).click();
    await expect(dlg.getByTestId("settings-add-dir").nth(1)).toHaveValue("/srv/new folder");
    await dlg.getByTestId("settings-add-dir-remove").first().click();
    await dlg.getByTestId("settings-add-dir-remove").first().click();
    await dlg.getByTestId("settings-save").click();
    await expect(dlg).toBeHidden();
    expect(await folderMock(page, (m) => m.centerSettings.careery)).not.toHaveProperty("addDirs");
    expect(await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "pick_directory"))).toHaveLength(0);
  });

  test("project settings (gear), remote: a relative folder blocks save and restart until corrected", async ({ page }) => {
    await page.goto("/");
    await folderMock(page, (m) => {
      m.centerSettings.careery = { addDirs: ["rel/path"] };
    });
    await goRemote(page);
    await gear(page).click();
    const dlg = page.getByTestId("settings-dialog");
    await dlg.getByTestId("settings-instructions").fill("x");
    await expect(dlg.getByTestId("settings-problem")).toContainText("参照フォルダは絶対パスで指定する");
    await expect(dlg.getByTestId("settings-save")).toBeDisabled();
    await expect(dlg.getByTestId("settings-restart")).toBeDisabled();
    await dlg.getByTestId("settings-add-dir").first().fill("/srv/fixed");
    await expect(dlg.getByTestId("settings-problem")).toHaveCount(0);
    await expect(dlg.getByTestId("settings-save")).toBeEnabled();
  });

  test("add dialog: folders show locally and remotely; remote paths are validated and sent", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    await expect(page.getByTestId("add-section-instructions")).toBeVisible();
    await expect(page.getByTestId("add-section-add-dirs")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("add-dialog")).toBeHidden();

    await goRemote(page);
    await page.getByTestId("open-add-session").click();
    await expect(page.getByTestId("add-section-instructions")).toBeVisible();
    await expect(page.getByTestId("add-section-add-dirs")).toBeVisible();
    await page.getByTestId("add-name").fill("pm-remote");
    await page.getByTestId("add-instructions").fill("remote の指示");
    await expect(page.getByTestId("add-add-dir-add")).toHaveText("パスを入力して追加");
    await page.getByTestId("add-add-dir-add").click();
    await page.getByTestId("add-add-dir").first().fill("rel/path");
    await expect(page.getByTestId("add-problem")).toContainText("参照フォルダは絶対パスで指定する");
    await expect(page.getByTestId("add-create")).toBeDisabled();
    await page.getByTestId("add-name").press("Enter");
    expect(await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "create_session"))).toHaveLength(0);
    await page.getByTestId("add-add-dir").first().fill("/srv/new ref");
    await page.getByTestId("add-create").click();
    await expect(page.getByTestId("add-dialog")).toBeHidden();
    const call = await folderMock(page, (m) => m.calls.find((c) => c.cmd === "create_session"));
    expect(call?.args).toMatchObject({ name: "pm-remote", settings: { instructions: "remote の指示", addDirs: ["/srv/new ref"] } });
    expect(await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "pick_directory"))).toHaveLength(0);
  });

  test("center-wide settings: folders are editable remotely and use the local picker once the sidecar is saved on", async ({ page }) => {
    await page.goto("/");
    await folderMock(page, (m) => {
      m.centerCommonSettings = { addDirs: ["/common/ref"] };
    });
    const dlg = page.getByTestId("settings-dialog");
    // ON
    await openCenterTab(page, "共通の設定");
    await expect(dlg.getByTestId("center-common-instructions")).toBeEnabled();
    await expect(dlg.getByTestId("center-common-section-add-dirs")).toBeVisible();
    await expect(dlg.getByTestId("center-common-add-dir").first()).toHaveValue("/common/ref");
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();

    // OFF + remote: edited and saved on the center view's 共通の設定 tab
    await goRemote(page);
    await openCenterTab(page, "共通の設定");
    await expect(dlg.getByTestId("center-common-instructions")).toBeEnabled();
    await expect(dlg.getByTestId("center-common-section-add-dirs")).toBeVisible();
    await expect(dlg.getByTestId("center-common-add-dir-row-pick")).toHaveCount(0);
    await dlg.getByTestId("center-common-add-dir").first().fill("rel/path");
    await expect(dlg.getByTestId("center-common-problem")).toContainText("参照フォルダは絶対パスで指定する");
    // the center view's save stays clickable: it shows the tab with the problem and saves nothing
    await dlg.getByTestId("settings-save").click();
    await expect(dlg.getByTestId("center-common-problem")).toBeVisible();
    expect(await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "center_call" && (c.args as { name?: string }).name === "center_settings_update"))).toHaveLength(0);
    await dlg.getByTestId("center-common-add-dir").first().fill("/common/remote");
    await dlg.getByTestId("center-common-add-dir-add").click();
    await dlg.getByTestId("center-common-add-dir").nth(1).fill("/common/new folder");
    await dlg.getByTestId("center-common-instructions").fill("remote の共通指示");
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const call = await folderMock(page, (m) => m.calls.find((c) => c.cmd === "center_call" && (c.args as { name?: string }).name === "center_settings_update"));
    expect(call?.args).toMatchObject({ arguments: { settings: { addDirs: ["/common/remote", "/common/new folder"] } } });
    expect(await folderMock(page, (m) => m.centerCommonSettings)).toEqual({ addDirs: ["/common/remote", "/common/new folder"], instructions: "remote の共通指示" });
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();

    // The sidecar is started in 接続 (a separate view, its draft is not shared); saved as on, the folders use the local picker.
    await page.getByTestId("open-settings").click();
    await page.getByTestId("center-start-sidecar").click();
    await page.getByTestId("settings-save").click();
    await expect(dlg).toBeHidden();
    await openCenterTab(page, "共通の設定");
    await expect(dlg.getByTestId("center-common-instructions")).toHaveValue("remote の共通指示");
    await expect(dlg.getByTestId("center-common-section-add-dirs")).toBeVisible();
    await expect(dlg.getByTestId("center-common-add-dir").first()).toHaveValue("/common/remote");
    await expect(dlg.getByTestId("center-common-add-dir").first()).toHaveAttribute("readonly", "");
    expect(await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "pick_directory"))).toHaveLength(0);
  });

  test("center-wide settings, sidecar ON + remote saved: switching off in 接続 and fixing the folders in the center view, each save keeps the other's values", async ({ page }) => {
    await page.goto("/");
    await folderMock(page, (m) => {
      m.center.remote = { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" };
      m.centerCommonSettings = { addDirs: ["/common/ref"] };
    });
    const dlg = page.getByTestId("settings-dialog");
    // 接続: the switch is turned off; it stays (it can be switched on again) until saved
    await page.getByTestId("open-settings").click();
    await page.getByTestId("center-enabled").click();
    await expect(page.getByTestId("center-enabled")).toBeVisible();
    await expect(page.getByTestId("center-enabled")).not.toBeChecked();
    await page.getByTestId("settings-save").click();
    await expect(dlg).toBeHidden();
    expect(await folderMock(page, (m) => m.center)).toMatchObject({ enabled: false, remote: { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" } });
    // the save in 接続 does not touch the center-wide settings
    expect(await folderMock(page, (m) => m.centerCommonSettings)).toEqual({ addDirs: ["/common/ref"] });

    // center view, 共通の設定: the folders are checked and sent
    await openCenterTab(page, "共通の設定");
    await expect(dlg.getByTestId("center-common-instructions")).toBeEnabled();
    await expect(dlg.getByTestId("center-common-section-add-dirs")).toBeVisible();
    await dlg.getByTestId("center-common-add-dir").first().fill("rel/path");
    await expect(dlg.getByTestId("center-common-problem")).toContainText("参照フォルダは絶対パスで指定する");
    // the center view's save stays clickable: it shows the tab with the problem and saves nothing
    await dlg.getByTestId("settings-save").click();
    await expect(dlg.getByTestId("center-common-problem")).toBeVisible();
    expect(await folderMock(page, (m) => m.calls.filter((c) => c.cmd === "center_call" && (c.args as { name?: string }).name === "center_settings_update"))).toHaveLength(0);
    await dlg.getByTestId("center-common-add-dir").first().fill("/common/other");
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    expect(await folderMock(page, (m) => m.centerCommonSettings)).toEqual({ addDirs: ["/common/other"] });
    // the save in the center view does not touch the connection
    expect(await folderMock(page, (m) => m.center)).toMatchObject({ enabled: false, remote: { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" } });
  });
});

test.describe("settings dialog: a server center named by its IP", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = false;
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
  });

  test("the IP alone is saved (the default port is not); a changed port is saved with it", async ({ page }) => {
    await expect(page.getByTestId("settings-save")).toBeDisabled();
    await page.getByTestId("center-server-host").fill("192.0.2.10");
    await page.getByTestId("center-server-port").fill("7910");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    expect((await mock(page, (m) => m.center)).server).toEqual({ host: "192.0.2.10" });
    // saved: this desktop now runs no center of its own, like with a pasted remote
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-server-host")).toHaveValue("192.0.2.10");
    await expect(page.getByTestId("center-server-port")).toHaveValue("");
    await expect(page.getByTestId("center-enabled")).toHaveCount(0);
    await expect(page.getByTestId("center-start-sidecar")).toBeVisible();
    await page.getByTestId("center-server-port").fill("8000");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    expect((await mock(page, (m) => m.center)).server).toEqual({ host: "192.0.2.10", port: 8000 });
    // emptying the IP removes the server
    await page.getByTestId("open-settings").click();
    await page.getByTestId("center-server-host").fill("");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    expect(await mock(page, (m) => m.center)).not.toHaveProperty("server");
  });

  test("bearer and port typed before the IP stay in their fields; the IP then joins them into one server", async ({ page }) => {
    const token = page.getByTestId("center-server-token");
    const port = page.getByTestId("center-server-port");
    await token.fill("tok-first-0123");
    await expect(token).toHaveValue("tok-first-0123");
    await port.fill("8000");
    await expect(port).toHaveValue("8000");
    await expect(token).toHaveValue("tok-first-0123");
    await page.getByTestId("center-server-host").fill("192.0.2.10");
    await expect(token).toHaveValue("tok-first-0123");
    await expect(port).toHaveValue("8000");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    expect((await mock(page, (m) => m.center)).server).toEqual({ host: "192.0.2.10", port: 8000, token: "tok-first-0123" });
  });

  test("a port out of range is not saved", async ({ page }) => {
    await page.getByTestId("center-server-host").fill("192.0.2.10");
    await page.getByTestId("center-server-port").fill("70000");
    // the save button is switched off while the port is out of range (the field shows why)
    await expect(page.getByTestId("settings-save")).toBeDisabled();
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    expect(await mock(page, (m) => m.center)).not.toHaveProperty("server");
  });

  test("a pasted remote that does not answer shows no error under the IP field", async ({ page }) => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await mock(page, (m) => {
      m.center.remote = { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" };
      (m as unknown as { centerReachable: boolean }).centerReachable = false;
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-remote-current")).toBeVisible();
    await expect(page.getByTestId("center-server-error")).toHaveCount(0);
  });

  test("a center that hands out no key shows the reason", async ({ page }) => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
    await mock(page, (m) => {
      m.center.server = { host: "192.0.2.10" };
      (m as unknown as { centerKeyRefused: string }).centerKeyRefused = "center が鍵を渡さない: この PC の IP が範囲の外";
    });
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-server-error")).toContainText("center が鍵を渡さない");
  });
});

test.describe("settings dialog: attached to a center this app did not start", () => {
  const open = async (page: Page, attached: boolean | string) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = true;
    });
    await page.evaluate((a) => {
      (window as unknown as { __BANTOU_MOCK__: { centerAttached: boolean | string } }).__BANTOU_MOCK__.centerAttached = a;
    }, attached);
    await openCenterTab(page, "状態");
    await expect(page.getByTestId("center-state")).toHaveText("attached");
  };

  test("the fields of the own center are switched off, with the reason; the switch stays", async ({ page }) => {
    await open(page, true);
    await expect(page.getByTestId("center-attached-note")).toBeVisible();
    await page.getByTestId("settings-dialog").getByRole("tab", { name: "この PC の center", exact: true }).click();
    await expect(page.getByTestId("center-attached-fields-note")).toBeVisible();
    for (const id of ["center-port", "center-token", "center-token-regenerate", "center-claude-path"]) await expect(page.getByTestId(id)).toBeDisabled();
    // the switch lives in 接続
    await page.keyboard.press("Escape");
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("center-enabled")).toBeEnabled();
  });

  test("a center that does not answer shows its reason instead of the note", async ({ page }) => {
    await open(page, "つないでいた center が居ない（port 7910 は空き）");
    await expect(page.getByTestId("center-status-section")).toContainText("つないでいた center が居ない");
    await expect(page.getByTestId("center-attached-note")).toHaveCount(0);
  });

  test("not attached: the fields are usable as before", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => {
      m.center.enabled = true;
    });
    await openCenterTab(page, "状態");
    await expect(page.getByTestId("center-state")).toHaveText("running");
    await page.getByTestId("settings-dialog").getByRole("tab", { name: "この PC の center", exact: true }).click();
    await expect(page.getByTestId("center-attached-fields-note")).toHaveCount(0);
    for (const id of ["center-port", "center-token", "center-token-regenerate", "center-claude-path"]) await expect(page.getByTestId(id)).toBeEnabled();
  });
});
