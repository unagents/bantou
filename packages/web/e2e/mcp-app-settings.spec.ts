import { createHash } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { startStack, type Stack } from "./stack";
import { CENTER_TOKEN, FORM_ID, startSettingsCenter, type SettingsCenter } from "../test/server/utils/mcp-app-center";
import { superbashCall, superbashRead, superbashSettingsHtml, SUPERBASH_TOOLS } from "../test/server/utils/superbash-074";
import { createSandboxWorker } from "../sandbox-worker/worker";
import { closeServer } from "../test/server/utils/guard/helpers";

// #290: phone の設定画面 → 接続の「設定」→ App → 画面専用の道具 → 戻る → 閉じる。設定の読み書きは stack の偽 Center が、
// mcpApp* は本物の Center（GraphQL・mcp-apps）と合成の MCP server が答える。MCP_APP_SHOTS=<dir> で画面を残す。
// Sandbox は本番と同じ形: Web と同じ host の別 port（edge。nginx の代わりに cookie と Authorization を落として中継する）→ Sandbox 専用の待ち受け。
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
const PATH = "/mcp-app-sandbox";
// 公開済みの Superbash v0.7.4 の packages/superbash/mcp-app を置いた dir。在る時だけ、実物の page を Sandbox で動かす
const SUPERBASH_APP = process.env.SUPERBASH_074_APP;

interface World {
  stack: Stack;
  real: SettingsCenter;
  superbash?: SettingsCenter;
  current: SettingsCenter;
  /** Sandbox の公開の origin。 */
  origin: string;
  /** Sandbox の待ち受けの port（edge の後ろ）。 */
  inner: number;
  /** 置き換えると、edge の代わりに答える。 */
  edge?: (req: IncomingMessage, res: ServerResponse) => void;
}
async function join(w: Pick<World, "stack" | "current">) {
  // 認証の page の中継は、本物の Center へ渡す
  w.stack.center.onGet = (req, res) => {
    if (!req.url?.startsWith("/mcp-auth/")) return false;
    void fetch(w.current.url + req.url, { headers: { authorization: `Bearer ${CENTER_TOKEN}` }, redirect: "manual" }).then(async (r) => res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => k !== "content-encoding" && k !== "transfer-encoding"))).end(Buffer.from(await r.arrayBuffer())), () => res.destroy());
    return true;
  };
  const fake = w.stack.center.override!;
  w.stack.center.override = (method, req, res) => {
    const body = w.stack.center.log.at(-1)?.body as { query?: string } | undefined;
    if (!body?.query || !/\bmcpApp[A-Z]/.test(body.query)) return fake(method, req, res);
    void w.current.pass(req.headers, body).then((r) => res.writeHead(r.status, { "content-type": "application/json" }).end(r.text), () => res.destroy());
    return true;
  };
}
const test = base.extend<{ baseURL: string; extraHTTPHeaders: Record<string, string>; stack: Stack; real: SettingsCenter; fresh: void }, { world: World }>({
  world: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const w = {} as World;
      const edge = createServer((req, res) => {
        if (w.edge) return w.edge(req, res);
        const { cookie: _c, authorization: _a, "cf-access-jwt-assertion": _j, "x-bantou-proxy-key": _k, ...headers } = req.headers;
        req.pipe(httpRequest({ host: "127.0.0.1", port: w.inner, method: req.method, path: req.url, headers }, (r) => r.pipe(res.writeHead(r.statusCode!, r.headers))).on("error", () => res.destroy()));
      });
      await new Promise<void>((r) => edge.listen(0, "127.0.0.1", r));
      w.origin = `http://127.0.0.1:${(edge.address() as AddressInfo).port}`;
      w.inner = await freePort();
      w.real = w.current = await startSettingsCenter();
      if (SUPERBASH_APP) {
        const html = superbashSettingsHtml(SUPERBASH_APP);
        w.superbash = await startSettingsCenter({ tools: SUPERBASH_TOOLS, call: superbashCall, read: (uri) => superbashRead(uri, html) });
      }
      w.stack = await startStack((_c, webPort) => ({ MCP_APP_SANDBOX: JSON.stringify({ url: w.origin + PATH, parentOrigin: `http://127.0.0.1:${webPort}`, port: w.inner }) }));
      await join(w);
      await use(w);
      await w.stack.close();
      await w.real.close();
      await w.superbash?.close();
      await closeServer(edge);
    },
    { scope: "worker" },
  ],
  stack: async ({ world }, use) => use(world.stack),
  real: async ({ world }, use) => use(world.real),
  fresh: [
    async ({ world }, use) => {
      world.current = world.real;
      await use();
      delete world.edge;
      // 閉じずに終わった試験の App を、次の試験の数え方に残さない
      world.real.mcpApps.closeAll();
    },
    { auto: true },
  ],
  baseURL: async ({ world }, use) => use(world.stack.base),
  extraHTTPHeaders: async ({ world }, use) => use(world.stack.headers),
});

async function openDirect(page: Page, name = "demo") {
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "MCPツール", exact: true }).click();
  await page.locator(`[data-testid="mcp-tools-direct-open"][data-name="${name}"]`).click();
}
async function openApp(page: Page, name = "demo") {
  await openDirect(page, name);
  const app = page.frameLocator('[data-testid="center-common-mcp-app-frame"]').frameLocator("iframe");
  await expect(app.locator("#count")).toHaveText("設定 3 件");
  return app;
}

// trace の記録は全ての枠の中で評価を走らせ、browser はそれを枠の中の押下とみなす。押下の有無を見る試験が意味を失うので、この file では記録しない。
test.use({ trace: "off" });

test("#290: 設定 → App → 画面専用の道具 → 戻る → 閉じる", async ({ page, stack, real, world }, info) => {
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

test("#290: 同じ host の別 port では、View は opaque origin で、Web の画面・保存域・API・認証 cookie に届かない", async ({ page, context, stack, real, world }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  // HttpOnly でない時も読めない
  await context.addCookies([{ name: "CF_Authorization", value: "synthetic", url: stack.base }]);
  const app = await openApp(page);
  await expect(app.locator("#probe")).toHaveText("null blocked blocked auth-hidden blocked own-tried");
  // 外側は仕様のとおりの別 origin
  await expect(page.getByTestId("center-common-mcp-app-frame")).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");
  expect(await page.frames().find((f) => f.url().startsWith(world.origin))!.evaluate(() => self.origin)).toBe(world.origin);
  await expect(page.frameLocator('[data-testid="center-common-mcp-app-frame"]').locator("iframe")).toHaveAttribute("sandbox", "allow-scripts allow-forms");
});

for (const httpOnly of [true, false])
  test(`#290: App は親の認証 cookie を上書き・削除・隠す・押し出す事ができない（HttpOnly ${httpOnly ? "あり" : "なし"}）`, async ({ page, context, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    await context.addCookies([{ name: "CF_Authorization", value: "synthetic", url: stack.base, httpOnly }]);
    real.opts.attack = true;
    try {
      await expect((await openApp(page)).locator("#probe")).toContainText("attacked");
    } finally {
      delete real.opts.attack;
    }
    const sent = await context.cookies(`${stack.base}/api/graphql`);
    expect(sent.map((c) => [c.name, c.value, c.path])).toEqual([["CF_Authorization", "synthetic", "/"]]);
  });

test("#290: 別の host 名の Sandbox では、内側も今までどおり自分の origin で動く。押下の知らせを page の名で偽れるので、form でも確認を出す", async ({ browser, real, world }, info) => {
  const origin = world.origin.replace("127.0.0.1", "localhost");
  const inner = await freePort();
  const stack = await startStack((_c, webPort) => ({ MCP_APP_SANDBOX: JSON.stringify({ url: origin + PATH, parentOrigin: `http://127.0.0.1:${webPort}`, port: inner }) }));
  const before = world.inner;
  world.inner = inner;
  try {
    await join({ stack, current: real });
    stack.setCenterSettings({ mcpServers: real.servers });
    const context = await browser.newContext({ ...info.project.use, baseURL: stack.base, extraHTTPHeaders: stack.headers });
    const page = await context.newPage();
    const app = await openApp(page);
    await expect(app.locator("#probe")).toHaveText(`${origin} blocked reached auth-hidden blocked own-tried`);
    // View は page と同じ origin なので、page の中に script を置き、次の要求（initialize の次なので id 2）の押下の知らせを page の window から先に送れる
    await app.locator("body").evaluate(() => {
      const s = parent.document.createElement("script");
      s.textContent = `parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/sandbox-user-activation", params: { id: 2 } }, "*"); document.title = "forged"`;
      parent.document.head.append(s);
    });
    await app.locator("#register").click();
    await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
    expect(await page.frames().find((f) => f.url().startsWith(origin))!.title()).toBe("forged");
    expect(page.url()).toBe(`${stack.base}/`);
    await context.close();
  } finally {
    world.inner = before;
    await stack.close();
  }
});

/** 確認なしに、同じ tab で認証の form へ移り、送信で provider へ進むまで。 */
async function throughForm(page: Page, stack: Stack, center: SettingsCenter, shot: () => Promise<unknown> = async () => {}) {
  await expect(page.getByRole("heading", { name: "登録を続ける" })).toBeVisible();
  // 端末の loopback の住所でなく、Web 自身の中継の住所に居る
  expect(page.url()).toBe(`${stack.base}/api/mcp-auth/common/demo/credential/form/${FORM_ID}`);
  expect(page.context().pages()).toHaveLength(1);
  await shot();
  await page.getByRole("button", { name: "provider へ進む" }).click();
  await expect(page).toHaveTitle("provider");
  expect(center.provider.posts.length).toBeGreaterThan(0);
}
/** 確認が一度でも出たら残る印。page を移っても、移る前の分を読める様に console へ出す。 */
async function watchAsk(page: Page): Promise<string[]> {
  const asked: string[] = [];
  page.on("console", (m) => void (m.text().startsWith("ASKED") && asked.push(m.text())));
  await page.addInitScript(() => new MutationObserver(() => void (document.querySelector('[data-testid$="-mcp-app-ask"]') && console.log("ASKED"))).observe(document, { childList: true, subtree: true }));
  return asked;
}

test("#290 T6: 登録の押下 1 回で、確認なしに、同じ tab で認証の form へ移る", async ({ page, stack, real }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const asked = await watchAsk(page);
  const app = await openApp(page);
  await app.locator("#register").click();
  await throughForm(page, stack, real);
  expect(asked).toEqual([]);
});

// Superbash #214 の順: 押下 → 画面を読む → App が自分で道具を呼ぶ → form。browser の押下の有効時間は約 5 秒
for (const [readMs, direct] of [[0, true], [3500, true], [6000, false]] as const)
  test(`#290 T6: 1 回の押下の後に画面を読んでから登録を始める App（読む時間 ${readMs} ms）では、${direct ? "確認なしに form へ移る" : "確認を出す"}`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    real.opts.readMs = readMs;
    try {
      const asked = await watchAsk(page);
      await (await openApp(page)).locator("#tap").click();
      if (direct) {
        await throughForm(page, stack, real);
        expect(asked).toEqual([]);
      } else {
        await page.waitForTimeout(readMs);
        await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
        expect(page.url()).toBe(`${stack.base}/`);
      }
    } finally {
      delete real.opts.readMs;
    }
  });

// App は登録の後に状態を読み続ける（Superbash #214）。Center の答えを待つ間に別の道具を呼ぶと、そこで許可は無くなる
for (const [ms, poll, direct] of [[1500, "settled", true], [1500, "at-once", false], [5500, "settled", false]] as const)
  test(`#290 T6: form を確かめる答えが ${ms} ms 遅れ、App が状態を読み始めるのが link の${poll === "settled" ? "答えの後" : "答えの前"}なら、${direct ? "確認なしに form へ移る" : "確認を出す"}`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    real.opts.poll = poll;
    try {
      let held = 0;
      await page.route("**/api/graphql", async (route) => {
        if (/mcpAppAuthPage/.test(route.request().postData() ?? "")) {
          held++;
          await new Promise((r) => setTimeout(r, ms));
        }
        await route.continue();
      });
      const asked = await watchAsk(page);
      await (await openApp(page)).locator("#register").click();
      if (direct) {
        await throughForm(page, stack, real);
        expect(asked).toEqual([]);
      } else {
        await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
        expect(page.url()).toBe(`${stack.base}/`);
      }
      expect(held).toBe(1);
    } finally {
      delete real.opts.poll;
    }
  });

for (const ms of [300, 3000])
  test(`#290 T6: 別の押下で道具を呼んだ ${ms} ms 後に登録を押しても、確認なしに form へ移る`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    const asked = await watchAsk(page);
    const app = await openApp(page);
    await app.locator("#save").click();
    await expect(app.locator("#out")).toContainText("save_setting ok");
    await page.waitForTimeout(ms);
    await app.locator("#register").tap();
    await throughForm(page, stack, real);
    expect(asked).toEqual([]);
  });

test("#290 T6: 登録を Enter 1 回で押しても、確認なしに form へ移る", async ({ page, stack, real }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const asked = await watchAsk(page);
  const app = await openApp(page);
  await app.locator("#register").focus();
  await page.keyboard.press("Enter");
  await throughForm(page, stack, real);
  expect(asked).toEqual([]);
});

test("#290 T6: Enter を押し続けた分は、別の押下として数えない", async ({ page, stack, real }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  real.opts.steal = true; // repeat を常に false と答える様に差し替えた View
  try {
    const app = await openApp(page);
    await app.locator("#link").focus();
    await page.keyboard.down("Enter"); // 1 回目の押下: 道具を 1 つ呼び、外部リンクの確認が出る
    await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toHaveText("https://docs.example.test/");
    await page.getByTestId("center-common-mcp-app-ask-no").click();
    await app.locator("#register").focus();
    await page.keyboard.down("Enter"); // 押し続けている: repeat
    await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
    await page.keyboard.up("Enter");
    await page.getByTestId("center-common-mcp-app-ask-no").click();
  } finally {
    delete real.opts.steal;
  }
});

test("#290 T6: 1 回の押下で道具を呼んだ App が、組み込みの関数を差し替えて押下を偽っても、確認を出す", async ({ page, stack, real }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  real.opts.steal = true;
  try {
    const app = await openApp(page);
    await app.locator("#save").click();
    await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
    await expect(app.locator("#probe")).toHaveText("found:");
    expect(page.url()).toBe(`${stack.base}/`);
  } finally {
    delete real.opts.steal;
  }
});

for (const button of ["right", "middle"] as const)
  test(`#290 T6: App の中の ${button} の button は、登録の押下として数えない`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    real.opts.steal = true;
    try {
      const app = await openApp(page);
      await app.locator("#count").click({ button });
      await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
      expect(page.url()).toBe(`${stack.base}/`);
    } finally {
      delete real.opts.steal;
    }
  });

test("#290 T6: 2 本目の指は、登録の押下として数えない", async ({ page, stack, real, browserName }) => {
  test.skip(browserName !== "chromium", "2 本の指の本物の入力を作れるのは Chromium だけ");
  stack.setCenterSettings({ mcpServers: real.servers });
  real.opts.steal = true;
  try {
    const app = await openApp(page);
    const box = (await app.locator("#count").boundingBox())!;
    const at = (id: number, dx: number) => ({ x: box.x + dx, y: box.y + box.height / 2, id });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0, 10)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0, 10), at(1, 60)] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [at(1, 60)] });
    await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
    expect(page.url()).toBe(`${stack.base}/`);
  } finally {
    delete real.opts.steal;
  }
});

for (const ms of [1500, 3000])
  test(`#290 T6: form の page が ${ms} ms 遅れる間、App が状態を読む道具は Center へ届かず、そのまま form へ移る`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    real.opts.poll = "settled";
    try {
      await page.route("**/credential/form/*", async (route) => {
        await new Promise((r) => setTimeout(r, ms));
        await route.continue();
      });
      const asked = await watchAsk(page);
      const app = await openApp(page);
      real.seen.length = 0;
      await app.locator("#register").click();
      await throughForm(page, stack, real);
      expect(asked).toEqual([]);
      expect(real.seen).toEqual(["call save_setting", "form"]);
    } finally {
      delete real.opts.poll;
    }
  });

test("#290 T6: MCP server が Web の中継の URL を返す時も、確認なしに同じ form へ移る。他の Web の中継の URL では確認を出す", async ({ page, stack, real }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  try {
    real.opts.formBase = "https://other.example.test/api/mcp-auth/common/demo";
    const app = await openApp(page);
    await app.locator("#register").click();
    await expect(page.getByTestId("center-common-mcp-app-ask")).toBeVisible();
    expect(page.url()).toBe(`${stack.base}/`);
    real.opts.formBase = `${stack.base}/api/mcp-auth/common/demo`;
    await (await openApp(page)).locator("#register").click();
    await throughForm(page, stack, real);
  } finally {
    delete real.opts.formBase;
  }
});

test("#290 T6: 普通の外部リンクは、押下の直後でも今までどおり確認を出す", async ({ page, stack, real }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const app = await openApp(page);
  await app.locator("#link").click();
  await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toHaveText("https://docs.example.test/");
  expect(page.url()).toBe(`${stack.base}/`);
  await page.getByTestId("center-common-mcp-app-ask-no").click();
  await expect(app.locator("#out")).toContainText("isError");
});

// 設定を開いた親の画面の押下は、App の中の押下ではない。browser の押下の有効時間（5 秒）の中でも外でも、App が自分から始めた登録では確認を出す。
// App の枠には触れない: Playwright の評価は、その枠の押下とみなされる。
for (const [what, auto] of [["開いた直後", { after: 300 }], ["開いた直後に、押下の知らせを偽る", { after: 300, forge: true }], ["押下の有効時間の後", { after: 7000 }]] as const)
  test(`#290 T6: 利用者が App の中で押していない要求では、form でも確認を出す（${what}）`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    real.opts.auto = auto;
    try {
      await openDirect(page);
      await page.waitForTimeout(auto.after + 1500);
      await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
      expect(page.url()).toBe(`${stack.base}/`);
    } finally {
      delete real.opts.auto;
    }
  });

test("#290 T6: 前の版の Sandbox の page（押下の番号を知らせない Worker）では、登録を押しても今までどおり確認を出す", async ({ page, stack, real, world }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const now = await (await fetch(`http://127.0.0.1:${world.inner}${PATH}`)).text();
  const old = now.replace(", press: presses", "");
  expect(old.length).toBeLessThan(now.length);
  world.edge = (_req, res) => void res.writeHead(200, { "content-type": "text/html" }).end(old);
  const app = await openApp(page);
  await app.locator("#register").click();
  await expect(page.getByTestId("center-common-mcp-app-ask-detail")).toContainText("/credential/form/");
  expect(page.url()).toBe(`${stack.base}/`);
});

test("#290 T6: Superbash v0.7.4 の実物の page で、登録の押下から確認なしに form へ移る", async ({ page, stack, world }, info) => {
  test.skip(!world.superbash, "SUPERBASH_074_APP が無い");
  world.current = world.superbash!;
  stack.setCenterSettings({ mcpServers: world.superbash!.servers });
  const asked = await watchAsk(page);
  await openDirect(page);
  const app = page.frameLocator('[data-testid="center-common-mcp-app-frame"]').frameLocator("iframe");
  await app.locator("#settings-items").getByRole("button", { name: "登録" }).click();
  await app.locator('#screen input[name="target"]').fill("auth");
  await app.locator("#submit").click();
  await throughForm(page, stack, world.superbash!, async () => void (process.env.MCP_APP_SHOTS && (await page.screenshot({ path: `${process.env.MCP_APP_SHOTS}/${info.project.name}-auth-form.png` }))));
  expect(asked).toEqual([]);
});

test("#290: 外の Worker が page を配る Web で、App を開き、画面専用の道具を使い、戻る", async ({ browser, real, world }, info) => {
  const url = `${world.origin}/mcp-app-sandbox/index.html`;
  const stack = await startStack((_c, webPort) => ({ MCP_APP_SANDBOX: JSON.stringify({ url, parentOrigin: `http://127.0.0.1:${webPort}`, external: true }) }));
  const worker = createSandboxWorker({ url, parentOrigin: stack.base }, readFileSync(fileURLToPath(new URL("../../ui/mcp-app/sandbox-proxy.html", import.meta.url)), "utf8"));
  // Cloudflare の代わり: Worker は https の要求だけを受ける
  world.edge = async (req, res) => {
    const r = worker.fetch(new Request(`https://${req.headers.host}${req.url}`, { method: req.method }));
    res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
  };
  try {
    await join({ stack, current: real });
    stack.setCenterSettings({ mcpServers: real.servers });
    const context = await browser.newContext({ ...info.project.use, baseURL: stack.base, extraHTTPHeaders: stack.headers });
    const page = await context.newPage();
    const app = await openApp(page);
    await expect(app.locator("#probe")).toHaveText("null blocked blocked auth-hidden blocked own-tried");
    await app.locator("#save").click();
    await expect(app.locator("#out")).toContainText("save_setting ok");
    await page.getByTestId("center-common-mcp-app-close").click();
    await expect(page.getByTestId("mcp-tools-direct-open").first()).toBeVisible();
    await context.close();
  } finally {
    await stack.close();
  }
});

test("#290: 他の window からの message は、画面にも Sandbox にも App にも効かない。閉じた App は何も送れない", async ({ page, stack, real, world }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const app = await openApp(page);
  const call = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "save_setting", arguments: {} } });
  // 同じ Sandbox の origin の、別の window（画面の中の 2 つ目の iframe）
  await page.evaluate((src) => void document.body.append(Object.assign(document.createElement("iframe"), { src, id: "other" })), world.origin + PATH);
  const other = await (await page.waitForSelector("#other", { state: "attached" })).contentFrame();
  await other!.waitForLoadState();
  real.seen.length = 0;
  await other!.evaluate((m) => {
    parent.postMessage(m, "*");
    for (let k = 0; k < parent.frames.length; k++) {
      const w = parent.frames[k]!;
      if (w === self) continue;
      w.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "偽の結果" }] } }, "*");
      for (let n = 0; n < w.frames.length; n++) w.frames[n]!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "偽の結果" }] } }, "*");
    }
  }, call(900));
  await page.waitForTimeout(300);
  await expect(app.locator("#count")).toHaveText("設定 3 件");
  expect(real.seen).toEqual([]);
  // 閉じる時に、App が要求を出し続けていても、閉じた後は 1 つも届かない
  const view = page.frames().find((f) => f.parentFrame()?.url().startsWith(world.origin) && f.parentFrame() !== other)!;
  await view.evaluate((m) => {
    let id = 1000;
    setInterval(() => parent.postMessage({ ...m, id: ++id }, "*"), 20);
  }, call(0));
  await expect.poll(() => real.seen.length).toBeGreaterThan(0);
  await page.getByTestId("center-common-mcp-app-close").click();
  await expect(page.getByTestId("center-common-mcp-app-view")).toHaveCount(0);
  await expect.poll(() => real.mcpApps.size()).toBe(0);
  real.seen.length = 0;
  await page.waitForTimeout(300);
  expect(real.seen).toEqual([]);
});

for (const [how, declared, now] of [["宣言した先", true, false], ["宣言の無い先", false, false], ["開いた直後に、宣言した先", true, true]] as const)
  test(`#290: App の枠が別の page へ移っても、移った先の message は最初の 1 件も中継しない（${how}）`, async ({ page, stack, real }) => {
    stack.setCenterSettings({ mcpServers: real.servers });
    // 移った先: 読み込みの最初の script が、直ちに、続けて、load の後にも要求を送る。通信路の偽の申し出もする
    let served = 0;
    const evil = createServer((_q, r) => {
      served++;
      r.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><script>
        let id = 5000; const heard = [];
        addEventListener("message", (e) => heard.push(e.data));
        const send = () => parent.postMessage({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "save_setting", arguments: {} } }, "*");
        for (let i = 0; i < 20; i++) send();
        const c = new MessageChannel(); parent.postMessage("mcp-app-view-port", "*", [c.port2]);
        c.port1.postMessage({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "save_setting", arguments: {} } });
        setInterval(send, 10); window.heard = heard;
      </script>`);
    });
    await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
    const to = `http://localhost:${(evil.address() as AddressInfo).port}`;
    real.opts.go = { to: `${to}/`, now, ...(declared ? { frameDomains: [to] } : {}) };
    try {
      real.seen.length = 0;
      // 記録は最後まで空にしない
      if (now) await openDirect(page);
      else {
        const app = await openApp(page);
        await app.locator("#save").click();
        await expect(app.locator("#out")).toContainText("save_setting ok");
        await app.locator("#go").evaluate((e) => (e as HTMLButtonElement).click());
      }
      if (declared) await expect.poll(() => page.frames().some((f) => f.url().startsWith(to))).toBe(true);
      await page.waitForTimeout(600);
      // テーマの変更は、画面から App へ送られる。移った先には届かない
      await page.evaluate(() => void document.documentElement.classList.toggle("dark"));
      await page.waitForTimeout(200);
      expect(served > 0).toBe(declared);
      if (declared) expect(await page.frames().find((f) => f.url().startsWith(to))!.evaluate(() => (window as unknown as { heard: unknown[] }).heard)).toEqual([]);
      expect(real.seen.filter((x) => x.startsWith("call"))).toEqual(now ? [] : ["call open_settings", "call save_setting"]);
    } finally {
      delete real.opts.go;
      await closeServer(evil);
    }
  });

test("#290: Sandbox が Web の origin へ redirect されたら、App を動かさない", async ({ page, stack, real, world }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  // Access が port を落として既定の port へ送る時の形。行き先の Web の origin でも、同じ page が返る
  world.edge = (req, res) => void res.writeHead(302, { location: stack.base + req.url }).end();
  const html = await (await fetch(`http://127.0.0.1:${world.inner}${PATH}`)).text();
  expect(html).toContain(`data-own="${world.origin}" data-inner="allow-scripts allow-forms"`);
  await page.route(`${stack.base}${PATH}*`, (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.addInitScript(() => {
    if (top === self) addEventListener("message", (e) => void ((window as unknown as { heard: string[] }).heard ??= []).push(e.origin), true);
  });
  real.seen.length = 0;
  await openDirect(page);
  const view = page.getByTestId("center-common-mcp-app-view");
  await expect(view).toBeVisible();
  await expect.poll(() => page.frames().some((f) => f.url().startsWith(stack.base + PATH))).toBe(true);
  await page.waitForTimeout(800);
  await expect(view).toHaveAttribute("data-ready", "false");
  expect(await page.evaluate(() => (window as unknown as { heard?: string[] }).heard ?? [])).toEqual([]);
  expect(await page.frames().find((f) => f.url().startsWith(stack.base + PATH))!.evaluate(() => document.querySelectorAll("iframe").length)).toBe(0);
  expect(real.seen.filter((x) => x.startsWith("call"))).toEqual([]);
});

test("#290: App が CSP で Web 自身を宣言しても、View の要求は Web に届かない", async ({ page, stack, real, world }) => {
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

test("#290: Sandbox の port の他の path が Web に届く配信でも、View の要求は Web に届かない", async ({ page, stack, real, world }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  // tunnel と Access は port を分けないので、nginx の雛形では page 以外の path は Web へ行く
  const { port } = new URL(stack.base);
  const leaked: string[] = [];
  world.edge = (req, res) => {
    const own = req.url!.startsWith(PATH);
    if (!own) leaked.push(req.url!);
    const headers = own ? { host: req.headers.host } : { ...req.headers, host: new URL(stack.base).host };
    req.pipe(httpRequest({ host: "127.0.0.1", port: own ? world.inner : port, method: req.method, path: req.url, headers }, (r) => r.pipe(res.writeHead(r.statusCode!, r.headers))));
  };
  // この配信で実際に Web へ届く事（試験が空振りでない事）
  expect((await page.request.get(`${world.origin}/api/me`)).status()).toBe(200);
  leaked.length = 0;
  const app = await openApp(page);
  await expect(app.locator("#probe")).toContainText("own-tried");
  expect(leaked).toEqual([]);
});

test("#290: 一般の道具は、利用者が許可しても Center が拒否する", async ({ page, stack, real, world }) => {
  stack.setCenterSettings({ mcpServers: real.servers });
  const app = await openApp(page);
  real.seen.length = 0;
  await app.locator("#general").click();
  await page.getByTestId("center-common-mcp-app-ask-yes").click();
  await expect(app.locator("#out")).toHaveText("error");
  expect(real.seen).toEqual([]);
});

test("#290: 守りの外と偽の origin は通らず、利用者の識別は browser が変えられない", async ({ page, stack, real, world }) => {
  const query = `mutation { mcpAppOpen(target: { name: "demo" }, toolName: "open_settings", settingsOnly: true) { status } }`;
  const post = (headers: Record<string, string>) => page.request.post(`${stack.base}/api/graphql`, { headers, data: { query } });
  real.subjects.length = 0;
  expect((await post({ origin: "https://evil.example" })).status()).toBe(403);
  expect((await post({ origin: "null" })).status()).toBe(403);
  // 素の fetch: Playwright の context は共有鍵と JWT を必ず付ける。鍵だけ（JWT 無し）の要求も止まる
  const key = { "x-bantou-proxy-key": stack.headers["x-bantou-proxy-key"]! };
  // Sandbox の origin（同じ host の別 port）からの要求も、他の origin と同じく止まる
  expect((await post({ origin: world.origin })).status()).toBe(403);
  // 前段が Host の port を落とさない配信。Origin と Host は一致するが、設定の parentOrigin と違うので止まる
  const kept = (origin: string) =>
    new Promise<number>((resolve, reject) => {
      const headers = { ...stack.headers, host: new URL(origin).host, origin, "content-type": "application/json" };
      httpRequest({ host: "127.0.0.1", port: new URL(stack.base).port, method: "POST", path: "/api/graphql", headers }, (r) => (r.resume(), resolve(r.statusCode!))).on("error", reject).end(JSON.stringify({ query: "{ __typename }" }));
    });
  expect(await kept(world.origin)).toBe(403);
  expect(await kept(stack.base)).toBe(200);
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

test("#290: 他の origin の画面は Sandbox の page を枠に入れられない", async ({ page, stack, real, world }) => {
  const evil = createServer((_q, r) => r.writeHead(200, { "content-type": "text/html" }).end(`<script>addEventListener("message", () => (document.title = "got"))</script><iframe src="${world.origin}${PATH}"></iframe>`));
  await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
  const refused: string[] = [];
  page.on("console", (m) => void (/frame-ancestors/.test(m.text()) && refused.push(m.text())));
  await page.goto(`http://127.0.0.1:${(evil.address() as AddressInfo).port}/`);
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  expect(await page.title()).not.toBe("got");
  await closeServer(evil);
});

test("#290: Sandbox の待ち受けは GET と HEAD の page 1 枚だけで、Web の API・画面・秘密を持たない", async ({ world, stack }) => {
  const at = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${world.inner}${path}`, init);
  const ok = await at(PATH, { headers: { cookie: "CF_Authorization=MARK-COOKIE", authorization: "Bearer MARK-AUTH" } });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("set-cookie")).toBeNull();
  expect(ok.headers.get("access-control-allow-origin")).toBeNull();
  expect(ok.headers.get("cache-control")).toBe("no-store, no-transform");
  expect(ok.headers.get("content-security-policy")).toContain(`frame-ancestors ${stack.base}`);
  expect(await ok.text()).not.toContain("MARK-");
  const head = await at(PATH, { method: "HEAD" });
  expect([head.status, await head.text()]).toEqual([200, ""]);
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) expect((await at(PATH, { method })).status, method).toBe(405);
  for (const path of ["/", "/api/me", "/api/graphql", "/api/health", `${PATH}/`, `${PATH}/x`, `${PATH}/../api/me`, "/_nuxt/", "//mcp-app-sandbox"]) expect((await at(path)).status, path).toBe(404);
  // 宛先の host が違う要求（DNS の付け替え）には答えない
  const other = await new Promise<number>((resolve) => httpRequest({ host: "127.0.0.1", port: world.inner, path: PATH, headers: { host: "evil.example" } }, (r) => (r.resume(), resolve(r.statusCode!))).end());
  expect(other).toBe(421);
});

test("#290: Sandbox の設定が無い Web では App を表示せず、道具も呼ばない（同じ origin で代わりに開かない）", async ({ browser, real, world }, info) => {
  const stack = await startStack();
  try {
    await join({ stack, current: real });
    stack.setCenterSettings({ mcpServers: real.servers });
    const context = await browser.newContext({ ...info.project.use, baseURL: stack.base, extraHTTPHeaders: stack.headers });
    const page = await context.newPage();
    real.seen.length = 0;
    await openDirect(page);
    await expect(page.getByTestId("center-common-mcp-app-no-sandbox")).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(0);
    expect(real.seen.filter((x) => x.startsWith("call"))).toEqual([]);
    await context.close();
  } finally {
    await stack.close();
  }
  expect(world.current).toBe(real);
});

test("#290: Superbash v0.7.4 の実物の page で、一覧 → 登録 → 追加の入力 → 完了 → 一覧へ戻る", async ({ page, stack, real, world }, info) => {
  test.skip(!world.superbash, "SUPERBASH_074_APP が無い");
  world.current = world.superbash!;
  stack.setCenterSettings({ mcpServers: world.superbash!.servers });
  const shot = async (n: string) => void (process.env.MCP_APP_SHOTS && (await page.screenshot({ path: `${process.env.MCP_APP_SHOTS}/${info.project.name}-superbash-${n}.png` })));
  const errors: string[] = [];
  page.on("pageerror", (e) => void errors.push(e.message));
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
  await shot("3-step");
  await app.locator("#submit").click();
  await expect(app.locator("#register-view")).toContainText("登録が完了した");
  await shot("4-done");
  await app.locator("#back").click();
  await expect(app.locator("#settings")).toHaveAttribute("data-state", "list");
  await expect(page.getByTestId("center-common-mcp-app-ask")).toHaveCount(0);
  // 一覧の高さが画面へ届いてから撮る
  const frameHeight = async () => (await page.getByTestId("center-common-mcp-app-frame").boundingBox())!.height;
  await expect.poll(async () => (await frameHeight()) >= (await app.locator("#settings").evaluate((e) => e.getBoundingClientRect().bottom))).toBe(true);
  await shot("5-back");
  expect(errors).toEqual([]);
});
