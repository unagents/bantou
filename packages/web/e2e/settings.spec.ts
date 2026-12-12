import { test as base, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { test } from "./fixtures";
import { startStack, type Stack } from "./stack";

const CENTER_TOKEN = "e2e-center-token-0123456789";
const CALLS_NOT_FOR_THE_WEB = ["center_status", "center_local_ips", "center_ip_status", "center_connect_snippets", "center_regenerate_token", "center_set_settings"];

interface Seen {
  rpc: { cmd: string; status: number }[];
  bodies: string[];
}

// Every answer the browser gets, and every /api/rpc call with its status.
function watch(page: Page): Seen {
  const seen: Seen = { rpc: [], bodies: [] };
  page.on("response", async (r) => {
    const m = new URL(r.url()).pathname.match(/^\/api\/rpc\/(.+)$/);
    if (m) seen.rpc.push({ cmd: decodeURIComponent(m[1]!), status: r.status() });
    try {
      seen.bodies.push(await r.text());
    } catch {
      // a stream or a redirect has no body to read
    }
  });
  return seen;
}

async function openCenter(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-tabs")).toBeVisible();
}

// The web shows no "接続" (connect) view at any width: no gear, no connect dialog. The settings are reached through
// the header's "center" (状態 / 共通の設定 / OpenSpec).
test.describe("settings (web mode: no connect view; the center view holds the settings)", () => {
  test("the session list has no settings gear, and the terminal page has none either", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/");
    await expect(page.getByTestId("open-center")).toBeVisible();
    await expect(page.getByTestId("web-settings-open")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "設定", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("web-center-section")).toHaveCount(0);
    await page.goto("/s/alpha");
    await expect(page.getByTestId("terminal-page")).toBeVisible();
    await expect(page.getByTestId("web-settings-open")).toHaveCount(0);
  });

  test("the header's center opens 状態 / 共通の設定 / OpenSpec, and 共通の設定 holds the settings", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    const seen = watch(page);
    await openCenter(page);
    const tabs = page.getByTestId("center-tabs");
    await expect(tabs.getByRole("tab", { name: "状態" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "共通の設定" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "OpenSpec" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "この PC の center" })).toHaveCount(0);
    await tabs.getByRole("tab", { name: "共通の設定" }).click();
    await expect(page.getByTestId("center-common-section")).toBeVisible();
    await tabs.getByRole("tab", { name: "OpenSpec" }).click();
    await expect(page.getByTestId("center-openspec-section")).toBeVisible();
    // the connect view is not reachable from here either
    await expect(page.getByTestId("web-center-section")).toHaveCount(0);
    for (const id of ["center-enabled", "center-port", "center-bind", "center-ip-banner", "center-start-sidecar", "center-token", "center-snippet", "center-remote-section"]) {
      await expect(page.getByTestId(id), id).toHaveCount(0);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("center-tabs")).toHaveCount(0);
    const called = seen.rpc.map((c) => c.cmd);
    for (const c of CALLS_NOT_FOR_THE_WEB) expect(called, c).not.toContain(c);
    expect(seen.rpc.filter((c) => c.status === 404)).toEqual([]);
  });

  test("the center token is in no answer, DOM or js while the center view is open", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    const seen = watch(page);
    await openCenter(page);
    await page.getByTestId("center-tabs").getByRole("tab", { name: "共通の設定" }).click();
    expect(await page.content()).not.toContain(CENTER_TOKEN);
    expect(seen.bodies.length).toBeGreaterThan(3);
    for (const b of seen.bodies) expect(b).not.toContain(CENTER_TOKEN);
    expect(stack.logs()).not.toContain(CENTER_TOKEN);
    const html = await (await fetch(stack.base + "/", { headers: stack.headers })).text();
    for (const src of html.match(/\/_nuxt\/[^"'\s]+\.js/g) ?? []) {
      expect(await (await fetch(stack.base + src, { headers: stack.headers })).text()).not.toContain(CENTER_TOKEN);
    }
  });
});

// A second backend whose env fixes the destination (CENTER_URL / CENTER_TOKEN): still no gear, the token is not shown.
base.describe("settings with CENTER_URL / CENTER_TOKEN set", () => {
  let pinned: Stack;
  base.beforeAll(async () => {
    pinned = await startStack((center) => ({ CENTER_URL: center.url, CENTER_TOKEN: CENTER_TOKEN }));
  });
  base.afterAll(async () => pinned.close());

  base("no gear; the center view opens and the token is not shown", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: pinned.base, extraHTTPHeaders: pinned.headers });
    const page = await ctx.newPage();
    const seen = watch(page);
    await openCenter(page);
    await expect(page.getByTestId("web-settings-open")).toHaveCount(0);
    expect(await page.content()).not.toContain(CENTER_TOKEN);
    for (const b of seen.bodies) expect(b).not.toContain(CENTER_TOKEN);
    expect(pinned.logs()).not.toContain(CENTER_TOKEN);
    await ctx.close();
  });
});
