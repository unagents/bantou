import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

// the fields of this PC's center are in the center view's "この PC の center" tab (shown only while the center is on)
async function openLocal(page: Page) {
  await page.getByTestId("open-center").click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg).toHaveAttribute("data-view", "center");
  await dlg.getByRole("tab", { name: "この PC の center", exact: true }).click();
  await expect(dlg.getByTestId("center-tab-panel-local")).toBeVisible();
  return dlg;
}

// off: the center view has no 「この PC の center」 tab (nor any of this PC's fields); leaves the dialog open
async function expectNoLocal(page: Page) {
  await page.getByTestId("open-center").click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg).toHaveAttribute("data-view", "center");
  await expect(dlg.getByRole("tab", { name: "共通の設定", exact: true })).toBeVisible();
  await expect(dlg.getByRole("tab", { name: "この PC の center", exact: true })).toHaveCount(0);
  return dlg;
}

// turn this PC's center on in 接続 and save (the center view has no toggle)
async function enableCenter(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  await page.getByTestId("center-enabled").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
}

// the center is already on in the backend (saved before this run)
const setEnabled = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __BANTOU_MOCK__: { center: { enabled: boolean } } }).__BANTOU_MOCK__.center.enabled = true;
  });

test("the settings dialog saves the center port and shows it again", async ({ page }) => {
  // the port belongs to this PC's center tab, which shows its fields only while the center is on
  await enableCenter(page);
  const dialog = await openLocal(page);
  await expect(page.getByTestId("center-port")).toHaveValue("7910");

  await page.getByTestId("center-port").fill("7920");
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible(); // the toast of the save in enableCenter may still be up
  // saving closes the dialog
  await expect(dialog).toBeHidden();

  await openLocal(page);
  await expect(page.getByTestId("center-port")).toHaveValue("7920");
});

test("the workspace has a folder dialog button: the picked folder goes into the field (cancel keeps it)", async ({ page }) => {
  await page.goto("/");
  await setEnabled(page);
  await openLocal(page);
  await expect(page.getByTestId("center-workspace")).toHaveValue("~/.bantou");
  await page.evaluate(() => {
    (window as unknown as { __BANTOU_MOCK__: { pickedDirectory: string | null } }).__BANTOU_MOCK__.pickedDirectory = null;
  });
  await expect(page.getByTestId("center-workspace")).toHaveAttribute("readonly", "");
  await page.getByTestId("center-workspace-pick").click();
  await expect(page.getByTestId("center-workspace")).toHaveValue("~/.bantou");
  await page.getByTestId("center-workspace").click();
  await expect(page.getByTestId("center-workspace")).toHaveValue("~/.bantou");
  await page.evaluate(() => {
    (window as unknown as { __BANTOU_MOCK__: { pickedDirectory: string | null } }).__BANTOU_MOCK__.pickedDirectory = "/Users/me/work";
  });
  await page.getByTestId("center-workspace").click();
  await expect(page.getByTestId("center-workspace")).toHaveValue("/Users/me/work");
  await expect(page.getByTestId("settings-save")).toBeEnabled();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true })).toBeVisible();
  await openLocal(page);
  await expect(page.getByTestId("center-workspace")).toHaveValue("/Users/me/work");
});

test("the workspace falls back to a text input when the folder dialog fails (value kept, typed value saved)", async ({ page }) => {
  await page.goto("/");
  await setEnabled(page);
  await openLocal(page);
  const ws = page.getByTestId("center-workspace");
  await expect(ws).toHaveValue("~/.bantou");
  await expect(ws).toHaveAttribute("readonly", "");
  await page.evaluate(() => {
    (window as unknown as { __BANTOU_MOCK__: { pickError: string | null } }).__BANTOU_MOCK__.pickError = "no dialog";
  });
  await ws.click();
  await expect(page.getByTestId("settings-error")).toContainText("no dialog");
  await expect(ws).toHaveValue("~/.bantou");
  await expect(ws).not.toHaveAttribute("readonly", "");
  await expect(page.getByTestId("center-workspace-pick")).toHaveCount(0);
  await ws.fill("/typed/ws");
  await expect(page.getByTestId("settings-save")).toBeEnabled();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true })).toBeVisible();
  await openLocal(page);
  await expect(page.getByTestId("center-workspace")).toHaveValue("/typed/ws");
});

test("save is disabled until something changes, and a change back to the loaded value disables it again", async ({ page }) => {
  await page.goto("/");
  // 接続: the toggle
  await page.getByTestId("open-settings").click();
  const save = page.getByTestId("settings-save");
  await expect(page.getByTestId("center-enabled")).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByTestId("center-enabled").click();
  await expect(save).toBeEnabled();
  await page.getByTestId("center-enabled").click();
  await expect(save).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();

  // the center view: the port
  await setEnabled(page);
  await openLocal(page);
  await expect(save).toBeDisabled();
  await page.getByTestId("center-port").fill("7920");
  await expect(save).toBeEnabled();
  await page.getByTestId("center-port").fill("7910");
  await expect(save).toBeDisabled();
});

test("regenerating the token is not a change; a new IP from the banner is", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const m = (window as unknown as { __BANTOU_MOCK__: { center: { enabled: boolean; bind: string } } }).__BANTOU_MOCK__;
    m.center.enabled = true;
    m.center.bind = "192.168.1.50";
  });
  await openLocal(page);
  const save = page.getByTestId("settings-save");
  await expect(save).toBeDisabled();

  await page.getByTestId("center-token-regenerate").click();
  await expect(page.getByTestId("center-token")).toHaveValue("mock-token-00000000000000000000000000000002");
  await expect(save).toBeDisabled();

  await page.getByTestId("center-ip-new").click();
  await expect(save).toBeEnabled();
});

test("a failed save keeps the dialog open and shows the error", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as unknown as { __BANTOU_MOCK__: { centerSetSettingsError: string } }).__BANTOU_MOCK__.centerSetSettingsError = "保存できない: mock";
  });
  await page.getByTestId("open-settings").click();
  await page.getByTestId("center-enabled").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-error")).toContainText("保存できない: mock");
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
});

test("regenerating the token changes the token field and the connection snippets", async ({ page }) => {
  await page.goto("/");
  await expectNoLocal(page);
  // the token section shows only while the center is enabled
  await expect(page.getByTestId("center-mcp-section")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await setEnabled(page);
  await openLocal(page);
  const token = page.getByTestId("center-token");
  const snippet = page.getByTestId("center-snippet");
  await expect(token).toHaveValue("mock-token-000000000000000000000001");
  await expect(snippet).toContainText("http://192.168.1.204:7910/mcp");
  await expect(snippet).toContainText("Bearer mock-token-000000000000000000000001");

  await page.getByTestId("center-token-regenerate").click();
  await expect(token).toHaveValue("mock-token-00000000000000000000000000000002");
  await expect(snippet).toContainText("Bearer mock-token-00000000000000000000000000000002");
  await expect(snippet).not.toContainText("000000000000000000000001");

  // the desktop's own field is for another PC's desktop: no `claude mcp add` tab (that one is in the MCP field, with a key that cannot resolve)
  await expect(page.getByTestId("center-snippet-tabs")).toHaveCount(0);
  await expect(page.getByText("desktop 用の接続設定")).toBeVisible();

  // the snippet follows the port draft too
  await page.getByTestId("center-port").fill("7920");
  await expect(snippet).toContainText("http://192.168.1.204:7920/mcp");
});

test("the connection target is IP, bearer, port in that order; a bearer is saved as center.server.token, an empty one leaves no key", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  const host = page.getByTestId("center-server-host");
  const token = page.getByTestId("center-server-token");
  const port = page.getByTestId("center-server-port");

  // top to bottom: IP, bearer, port (port is last; it is empty normally)
  const y = async (l: typeof host) => (await l.boundingBox())!.y;
  const [yh, yt, yp] = [await y(host), await y(token), await y(port)];
  expect(yh).toBeLessThan(yt);
  expect(yt).toBeLessThan(yp);
  await expect(port).toHaveValue("");
  await expect(page.getByTestId("center-remote-paste")).toHaveCount(0);

  const centerOf = () => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: { center: { server?: Record<string, unknown> } } }).__BANTOU_MOCK__.center);
  await host.fill("192.168.1.200");
  await token.fill("tok-bearer-0123");
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  expect((await centerOf()).server).toEqual({ host: "192.168.1.200", token: "tok-bearer-0123" });

  // reopened: the bearer is shown; emptying it removes the key (the center's key is used)
  await page.getByTestId("open-settings").click();
  await expect(token).toHaveValue("tok-bearer-0123");
  await token.fill("");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  const server = (await centerOf()).server!;
  expect(server).toEqual({ host: "192.168.1.200" });
  expect(server).not.toHaveProperty("token");
});

test("the saved connection target (remote) shows with a clear button only when there is one", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("center-remote-current")).toHaveCount(0);
  await expect(page.getByTestId("center-remote-clear")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();

  await page.evaluate(() => {
    const m = (window as unknown as { __BANTOU_MOCK__: { center: Record<string, unknown> } }).__BANTOU_MOCK__;
    m.center.remote = { url: "http://mac200:7910/mcp", token: "tok-saved-remote-0123" };
  });
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("center-remote-current")).toContainText("http://mac200:7910/mcp");
  await expect(page.getByTestId("center-remote-current")).toContainText("あり");
  // the same as the saved value: nothing to save
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  // clearing is a change; saved, it removes the remote and the section goes
  await page.getByTestId("center-remote-clear").click();
  await expect(page.getByTestId("center-remote-current")).toBeHidden();
  await expect(page.getByTestId("settings-save")).toBeEnabled();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("center-remote-current")).toHaveCount(0);
});

test("one IP choice is the host of the connection snippets (the center listens on all addresses)", async ({ page }) => {
  await page.goto("/");
  await setEnabled(page);
  await openLocal(page);
  const bind = page.getByTestId("center-bind");
  const snippet = page.getByTestId("center-snippet");

  // the old free-text bind and the separate connection-IP field are gone
  await expect(page.getByTestId("center-connect-host")).toHaveCount(0);
  await expect(bind).toHaveJSProperty("tagName", "BUTTON");

  // nothing saved: the first external IPv4 (LAN first) is the default and names itself in the snippet
  await expect(bind).toContainText("192.168.1.204");
  await expect(snippet).toContainText("http://192.168.1.204:7910/mcp");
  await expect(page.getByTestId("center-ip-banner")).toHaveCount(0);

  // this machine's IPs are the choices: IPv4 first, then IPv6
  await bind.click();
  await expect(page.getByRole("option")).toHaveText(["192.168.1.204", "100.64.0.9", "127.0.0.1", "fd7a::5"]);
  await page.getByRole("option", { name: "100.64.0.9" }).click();
  await expect(bind).toContainText("100.64.0.9");
  await expect(snippet).toContainText("http://100.64.0.9:7910/mcp");
  await expect(snippet).not.toContainText("127.0.0.1");
  await expect(page.getByTestId("center-bind-warning")).toBeVisible();

  // IPv6 goes into the URL in brackets
  await bind.click();
  await page.getByRole("option", { name: "fd7a::5" }).click();
  await expect(snippet).toContainText("http://[fd7a::5]:7910/mcp");

  // 127.0.0.1 stays in the list and can be chosen
  await bind.click();
  await page.getByRole("option", { name: "127.0.0.1" }).click();
  await expect(snippet).toContainText("http://127.0.0.1:7910/mcp");

  // the choice is saved as the bind and comes back
  await bind.click();
  await page.getByRole("option", { name: "100.64.0.9" }).click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true })).toBeVisible();
  const saved = await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: { center: { bind: string } } }).__BANTOU_MOCK__.center.bind);
  expect(saved).toBe("100.64.0.9");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await openLocal(page);
  await expect(page.getByTestId("center-bind")).toContainText("100.64.0.9");
  await expect(snippet).toContainText("http://100.64.0.9:7910/mcp");
});

test("center on shows this PC's token and snippets instead of IP, bearer and port, off the reverse", async ({ page }) => {
  await page.goto("/");
  const own = ["center-own-section", "center-token", "center-snippet", "center-bind"];
  const remote = ["center-remote-section", "center-server-host", "center-server-token", "center-server-port"];

  // OFF: 接続 has only IP, bearer and port; this PC's tab has none of its fields
  await page.getByTestId("open-settings").click();
  for (const id of remote) await expect(page.getByTestId(id)).toBeVisible();
  for (const id of own) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  // off: the center view has no 「この PC の center」 tab (nor any of its fields)
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("settings-dialog")).toHaveAttribute("data-view", "center");
  await expect(page.getByTestId("settings-dialog").getByRole("tab", { name: "共通の設定", exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-dialog").getByRole("tab", { name: "この PC の center", exact: true })).toHaveCount(0);
  for (const id of own) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();

  // ON: no connection fields in 接続; this PC's token and snippets in its tab
  await page.getByTestId("open-settings").click();
  await page.getByTestId("center-enabled").click();
  for (const id of remote) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await openLocal(page);
  for (const id of own) await expect(page.getByTestId(id).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();

  // OFF again: back to IP, bearer and port
  await page.getByTestId("open-settings").click();
  await page.getByTestId("center-enabled").click();
  for (const id of remote) await expect(page.getByTestId(id)).toBeVisible();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await expectNoLocal(page);
  for (const id of own) await expect(page.getByTestId(id)).toHaveCount(0);
});

test("center off hides this host's center settings, keeps IP, bearer and port, and keeps saved values", async ({ page }) => {
  await page.goto("/");
  // saved values in the backend while the center is off
  await page.evaluate(() => {
    const m = (window as unknown as { __BANTOU_MOCK__: { center: Record<string, unknown> } }).__BANTOU_MOCK__;
    Object.assign(m.center, {
      port: 7955,
      bind: "100.64.0.9",
      claudePath: "/opt/claude",
      workspace: "/work/saved",
    });
  });
  const own = [
    "center-own-section",
    "center-port",
    "center-bind",
    "center-claude-path",
    "center-workspace",
    "center-token",
    "center-snippet",
  ];
  const toggleAndSave = async () => {
    await page.getByTestId("open-settings").click();
    await page.getByTestId("center-enabled").click();
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();
  };

  // OFF: only the toggle for this host's center, plus IP, bearer and port
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("center-enabled")).toBeVisible();
  for (const id of own) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId("center-remote-section")).toBeVisible();
  await expect(page.getByTestId("center-server-host")).toBeVisible();
  await close();
  await expectNoLocal(page);
  for (const id of own) await expect(page.getByTestId(id)).toHaveCount(0);
  await close();

  // ON: everything shows, with the saved values (IP, bearer and port give way)
  await toggleAndSave();
  await openLocal(page);
  for (const id of own) await expect(page.getByTestId(id).first()).toBeVisible();
  await expect(page.getByTestId("center-port")).toHaveValue("7955");
  await expect(page.getByTestId("center-bind")).toContainText("100.64.0.9");
  await expect(page.getByTestId("center-claude-path")).toHaveValue("/opt/claude");
  await expect(page.getByTestId("center-workspace")).toHaveValue("/work/saved");
  await close();
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("center-remote-section")).toHaveCount(0);
  await close();

  // OFF again and ON again: nothing was reset
  await toggleAndSave();
  await expectNoLocal(page);
  for (const id of own) await expect(page.getByTestId(id)).toHaveCount(0);
  await close();
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("center-remote-section")).toBeVisible();
  await close();
  await toggleAndSave();
  await openLocal(page);
  await expect(page.getByTestId("center-port")).toHaveValue("7955");
  await expect(page.getByTestId("center-workspace")).toHaveValue("/work/saved");
});

type MockHandle = { __BANTOU_MOCK__: { center: { bind: string }; localIps: string[]; centerBindFailed: boolean } };

test("nothing saved and no external IP: the default is 127.0.0.1, which stays selectable", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as unknown as MockHandle).__BANTOU_MOCK__.localIps = ["127.0.0.1", "fd7a::5"];
  });
  await setEnabled(page);
  await openLocal(page);
  await expect(page.getByTestId("center-bind")).toContainText("127.0.0.1");
  await expect(page.getByTestId("center-snippet")).toContainText("http://127.0.0.1:7910/mcp");
  await expect(page.getByTestId("center-ip-banner")).toHaveCount(0);
});

test("a saved IP that is still on this machine shows no banner", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const m = (window as unknown as MockHandle).__BANTOU_MOCK__;
    m.center.bind = "100.64.0.9";
  });
  await setEnabled(page);
  await openLocal(page);
  await expect(page.getByTestId("center-bind")).toContainText("100.64.0.9");
  await expect(page.getByTestId("center-ip-banner")).toHaveCount(0);
});

async function openWithVanishedIp(page: import("@playwright/test").Page) {
  await page.goto("/");
  // the saved IP is no longer one of this machine's addresses
  await page.evaluate(() => {
    (window as unknown as MockHandle).__BANTOU_MOCK__.center.bind = "192.168.1.50";
  });
  await setEnabled(page);
  await openLocal(page);
}

test("a vanished saved IP is reported with the current candidates, and nothing changes until chosen", async ({ page }) => {
  await openWithVanishedIp(page);
  const banner = page.getByTestId("center-ip-banner");
  await expect(banner).toBeVisible();
  await expect(page.getByTestId("center-ip-banner-missing")).toContainText("保存の IP 192.168.1.50 は今このマシンに無い");
  await expect(page.getByTestId("center-ip-banner-missing")).toContainText("192.168.1.204, 100.64.0.9, 127.0.0.1, fd7a::5");
  // not switched by itself: the saved IP is still the one in use
  await expect(page.getByTestId("center-bind")).toContainText("192.168.1.50");
  await expect(page.getByTestId("center-snippet")).toContainText("http://192.168.1.50:7910/mcp");
  // the default for "a new IP" is the first external IPv4
  await expect(page.getByTestId("center-ip-new-select")).toContainText("192.168.1.204");
});

test("choosing 'keep the same IP' keeps the saved IP and is not a change", async ({ page }) => {
  await page.goto("/");
  // center already on and its saved IP vanished: nothing is edited, so only the IP choice is in play
  await page.evaluate(() => {
    const m = (window as unknown as MockHandle).__BANTOU_MOCK__;
    m.center.bind = "192.168.1.50";
    (m.center as unknown as { enabled: boolean }).enabled = true;
  });
  await openLocal(page);
  await expect(page.getByTestId("center-ip-banner")).toBeVisible();
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("center-ip-keep").click();
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await expect(page.getByTestId("center-ip-banner")).toHaveCount(0);
  await expect(page.getByTestId("center-bind")).toContainText("192.168.1.50");
  await expect(page.getByTestId("center-snippet")).toContainText("http://192.168.1.50:7910/mcp");
  const saved = await page.evaluate(() => (window as unknown as MockHandle).__BANTOU_MOCK__.center.bind);
  expect(saved).toBe("192.168.1.50");
});

test("choosing 'a new IP' switches to the first external IP, saves it and updates the connection settings", async ({ page }) => {
  await openWithVanishedIp(page);
  await page.getByTestId("center-ip-new").click();
  await expect(page.getByTestId("center-bind")).toContainText("192.168.1.204");
  await expect(page.getByTestId("center-snippet")).toContainText("http://192.168.1.204:7910/mcp");
  await expect(page.getByTestId("center-snippet")).not.toContainText("192.168.1.50");
  // nothing is stored before save
  expect(await page.evaluate(() => (window as unknown as MockHandle).__BANTOU_MOCK__.center.bind)).toBe("192.168.1.50");
  await page.getByTestId("settings-save").click();
  await expect(page.getByText("設定を保存した", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as MockHandle).__BANTOU_MOCK__.center.bind)).toBe("192.168.1.204");
  await expect(page.getByTestId("settings-dialog")).toBeHidden();

  // another candidate can be picked instead of the default
  await page.evaluate(() => {
    (window as unknown as MockHandle).__BANTOU_MOCK__.center.bind = "192.168.1.50";
  });
  await openLocal(page);
  await expect(page.getByTestId("center-ip-banner")).toBeVisible();
  await page.getByTestId("center-ip-new-select").click();
  await page.getByRole("option", { name: "100.64.0.9" }).click();
  await expect(page.getByTestId("center-snippet")).toContainText("http://100.64.0.9:7910/mcp");
});

test("a center that could not listen shows the same IP banner", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const m = (window as unknown as MockHandle).__BANTOU_MOCK__;
    m.center.bind = "192.168.1.204";
    m.centerBindFailed = true;
  });
  await setEnabled(page);
  await openLocal(page);
  await expect(page.getByTestId("center-ip-banner")).toBeVisible();
  await expect(page.getByTestId("center-ip-banner-bind-failed")).toBeVisible();
  await expect(page.getByTestId("center-ip-banner-missing")).toHaveCount(0);
});
