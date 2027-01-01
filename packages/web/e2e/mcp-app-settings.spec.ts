import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { Stack } from "./stack";
import { startSettingsCenter, type SettingsCenter } from "../test/server/utils/mcp-app-center";
import { superbashCall, superbashRead, superbashSettingsHtml, SUPERBASH_TOOLS } from "../test/server/utils/superbash-074";
import { closeServer } from "../test/server/utils/guard/helpers";

// #290: phone の設定画面 → 接続の「設定」→ App → 画面専用の道具 → 戻る → 閉じる。設定の読み書きは stack の偽 Center が、
// mcpApp* は本物の Center（GraphQL・mcp-apps）と合成の MCP server が答える。MCP_APP_SHOTS=<dir> で画面を残す。
let real: SettingsCenter;
let superbash: SettingsCenter | undefined;
// 公開済みの Superbash v0.7.4 の packages/superbash/mcp-app を置いた dir。在る時だけ、実物の page を Sandbox で動かす
const SUPERBASH_APP = process.env.SUPERBASH_074_APP;
let fake: NonNullable<Stack["center"]["override"]>;
let current: SettingsCenter;
test.beforeEach(() => void (current = real));
test.beforeAll(async ({ stack }) => {
  real = await startSettingsCenter();
  if (SUPERBASH_APP) {
    const html = superbashSettingsHtml(SUPERBASH_APP);
    superbash = await startSettingsCenter({ tools: SUPERBASH_TOOLS, call: superbashCall, read: (uri) => superbashRead(uri, html) });
  }
  fake = stack.center.override!;
  stack.center.override = (method, req, res) => {
    const body = stack.center.log.at(-1)?.body as { query?: string } | undefined;
    if (!body?.query || !/\bmcpApp[A-Z]/.test(body.query)) return fake(method, req, res);
    void current.pass(req.headers, body).then((r) => res.writeHead(r.status, { "content-type": "application/json" }).end(r.text), () => res.destroy());
    return true;
  };
});
// stack は worker で共有なので、後の spec のために戻す
test.afterAll(async ({ stack }) => {
  stack.center.override = fake;
  stack.setCenterSettings({});
  await real?.close();
  await superbash?.close();
});

async function openApp(page: Page, name = "demo") {
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "MCPツール", exact: true }).click();
  await page.locator(`[data-testid="mcp-tools-direct-open"][data-name="${name}"]`).click();
  const app = page.frameLocator('[data-testid="center-common-mcp-app-frame"]').frameLocator("iframe");
  await expect(app.locator("#count")).toHaveText("設定 3 件");
  return app;
}

test("#290: 設定 → App → 画面専用の道具 → 戻る → 閉じる", async ({ page, stack }, info) => {
  const shot = async (n: string) => void (process.env.MCP_APP_SHOTS && (await page.screenshot({ path: `${process.env.MCP_APP_SHOTS}/${info.project.name}-${n}.png` })));
  stack.setCenterSettings({ mcpServers: real.servers });
  real.seen.length = 0;
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "MCPツール", exact: true }).click();
  await expect(page.getByTestId("mcp-tools-direct-open").first()).toBeVisible();
  await shot("1-settings");
  const app = await openApp(page);
  await shot("2-app");
  await app.locator("#save").click();
  await expect(app.locator("#out")).toContainText("save_setting ok");
  await expect(page.getByTestId("center-common-mcp-app-ask")).toHaveCount(0);
  await shot("3-tool");
  await app.locator("#read").click();
  await expect(app.locator("#out")).toContainText("register");
  await page.getByTestId("center-common-mcp-app-close").click();
  await expect(page.getByTestId("center-common-mcp-app-view")).toHaveCount(0);
  await expect(page.getByTestId("mcp-tools-direct-open").first()).toBeVisible();
  await expect.poll(() => real.mcpApps.size()).toBe(0);
  await shot("4-back");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
  await shot("5-closed");
  expect(real.seen.filter((s) => s.startsWith("call"))).toEqual(["call open_settings", "call save_setting"]);
});

test("#290: View は opaque origin で、Web の画面・保存域・API に届かない", async ({ page, stack }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const app = await openApp(page);
  await expect(app.locator("#probe")).toHaveText("null blocked blocked blocked");
  await expect(page.getByTestId("center-common-mcp-app-frame")).toHaveAttribute("sandbox", "allow-scripts");
});

test("#290: App が CSP で Web 自身を宣言しても、View の要求は Web に届かない", async ({ page, stack }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const reached: string[] = [];
  page.on("response", (r) => void (r.url().includes("reach=") && reached.push(r.url())));
  real.opts.reach = stack.base;
  try {
    const app = await openApp(page);
    await expect(app.locator("#probe")).toContainText("tried");
  } finally {
    delete real.opts.reach;
  }
  expect(reached).toEqual([]);
});

test("#290: 一般の道具は、利用者が許可しても Center が拒否する", async ({ page, stack }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const app = await openApp(page);
  real.seen.length = 0;
  await app.locator("#general").click();
  await page.getByTestId("center-common-mcp-app-ask-yes").click();
  await expect(app.locator("#out")).toHaveText("error");
  expect(real.seen).toEqual([]);
});

test("#290: 守りの外と偽の origin は通らず、利用者の識別は browser が変えられない", async ({ page, stack }) => {
  const query = `mutation { mcpAppOpen(target: { name: "demo" }, toolName: "open_settings", settingsOnly: true) { status } }`;
  const post = (headers: Record<string, string>) => page.request.post(`${stack.base}/api/graphql`, { headers, data: { query } });
  real.subjects.length = 0;
  expect((await post({ origin: "https://evil.example" })).status()).toBe(403);
  expect((await post({ origin: "null" })).status()).toBe(403);
  // 素の fetch: Playwright の context は共有鍵と JWT を必ず付ける。鍵だけ（JWT 無し）の要求も止まる
  const key = { "x-bantou-proxy-key": stack.headers["x-bantou-proxy-key"]! };
  for (const [headers, status] of [[{}, 403], [key, 401]] as [Record<string, string>, number][]) {
    expect((await fetch(`${stack.base}/api/mcp-app-sandbox`, { headers })).status).toBe(status);
    expect((await fetch(`${stack.base}/api/graphql`, { method: "POST", headers: { ...headers, origin: stack.base, "content-type": "application/json" }, body: JSON.stringify({ query }) })).status).toBe(status);
  }
  expect(real.subjects).toEqual([]);
  const ok = await post({ origin: stack.base, "x-bantou-web-subject": "f".repeat(64) });
  expect((await ok.json()).data.mcpAppOpen.status).toBe("OK");
  const me = (await (await page.request.get(`${stack.base}/api/me`)).json()) as { email: string };
  expect(real.subjects).toEqual([createHash("sha256").update(me.email).digest("hex")]);
});

test("#290: 他の origin の画面は Sandbox の page を枠に入れられない", async ({ page, stack }) => {
  const evil = createServer((_q, r) => r.writeHead(200, { "content-type": "text/html" }).end(`<script>addEventListener("message", () => (document.title = "got"))</script><iframe src="${stack.base}/api/mcp-app-sandbox"></iframe>`));
  await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
  const refused: string[] = [];
  page.on("console", (m) => void (/frame-ancestors/.test(m.text()) && refused.push(m.text())));
  await page.goto(`http://127.0.0.1:${(evil.address() as AddressInfo).port}/`);
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  expect(await page.title()).not.toBe("got");
  await closeServer(evil);
});

test("#290: Superbash v0.7.4 の実物の page で、一覧 → 登録 → 追加の入力 → 完了 → 一覧へ戻る", async ({ page, stack }, info) => {
  test.skip(!superbash, "SUPERBASH_074_APP が無い");
  current = superbash!;
  stack.setCenterSettings({ mcpServers: superbash!.servers });
  const shot = async (n: string) => void (process.env.MCP_APP_SHOTS && (await page.screenshot({ path: `${process.env.MCP_APP_SHOTS}/${info.project.name}-superbash-${n}.png` })));
  const errors: string[] = [];
  // WebKit は、隔離で届かない frame に触れた記録（proxy が例外を受けて srcdoc に替える所）も page の error として出す
  page.on("pageerror", (e) => void (/^Blocked a frame at .* from accessing a frame at "null"/.test(e.message) || errors.push(e.message)));
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "MCPツール", exact: true }).click();
  await page.locator('[data-testid="mcp-tools-direct-open"][data-name="demo"]').click();
  const app = page.frameLocator('[data-testid="center-common-mcp-app-frame"]').frameLocator("iframe");
  await expect(app.locator("#settings")).toHaveAttribute("data-state", "list");
  await shot("1-list");
  await app.locator("#settings-items").getByRole("button", { name: "登録" }).click();
  await expect(app.locator("#screen")).toContainText("probe の登録");
  await app.locator('#screen input[name="target"]').fill("synthetic");
  await shot("2-register");
  await app.locator("#submit").click();
  await expect(app.locator("#screen")).toContainText("追加の入力");
  await app.locator('#screen input[name="code"]').fill("synthetic");
  await app.locator("#submit").click();
  await expect(app.locator("#register-view")).toContainText("登録が完了した");
  await shot("3-done");
  await app.locator("#back").click();
  await expect(app.locator("#settings")).toHaveAttribute("data-state", "list");
  await expect(page.getByTestId("center-common-mcp-app-ask")).toHaveCount(0);
  expect(errors).toEqual([]);
});
