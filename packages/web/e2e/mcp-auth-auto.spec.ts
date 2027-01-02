import { expect, test as base, type Page } from "@playwright/test";
import { startAutoChain, type AutoChain } from "../test/server/utils/mcp-auth-auto-chain";

// 認証用の form の自動の送信（#286、docs/adr/0002）。App の画面は使わず、画面が送る GraphQL を試験が送り、Web の page から同じ tab で移る。
// 宛先は合成の https の provider（自己署名）だけ。MCP_AUTH_SHOTS=<dir> で画面を残す。
const test = base.extend<object, { chain: AutoChain }>({
  chain: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const c = await startAutoChain();
      await use(c);
      await c.close();
    },
    { scope: "worker" },
  ],
});
test.use({ ignoreHTTPSErrors: true });

const AUTO = "navigate document";
const marks = (c: AutoChain) => c.gets.map((h) => `${h["sec-fetch-mode"]} ${h["sec-fetch-dest"]}`);

/** Web の page に居る状態。cookie は、form の page から読めない事を見るための物。 */
async function onWeb(page: Page, c: AutoChain, email?: string) {
  c.posts.length = c.gets.length = c.clock.skip = 0;
  c.mode.page = "ok";
  // 守りの header は Web への要求にだけ付ける（他の header は browser の物のまま）
  await page.route(`${c.web}/**`, (r) => r.continue({ headers: { ...r.request().headers(), ...c.headers(email) } }));
  await page.goto(`${c.web}/`);
}
const go = (page: Page, path: string) => page.evaluate((p) => void location.assign(p), path);
/** 手動の page で止まっていて、button を押すと 1 回だけ届く。 */
async function byHand(page: Page, c: AutoChain) {
  await expect(page).toHaveTitle("form");
  await page.waitForTimeout(500);
  expect(c.posts).toHaveLength(0);
  const b = (await page.getByRole("button", { name: "Continue" }).boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page).toHaveTitle("provider");
  expect(c.posts).toHaveLength(1);
}

test("許可の在る接続では、渡した form へ移ると、押さずに provider へ 1 回だけ POST が届く", async ({ page, chain: c }, info) => {
  await onWeb(page, c);
  const path = await c.register("on");
  await go(page, path);
  await expect(page).toHaveTitle("provider");
  if (process.env.MCP_AUTH_SHOTS) await page.screenshot({ path: `${process.env.MCP_AUTH_SHOTS}/${info.project.name}-auto-provider.png` });
  await page.waitForTimeout(500);
  expect(c.posts.map((p) => [p.path, p.body, p.origin])).toEqual([["/apps/new", "submit=x", "null"]]);
  expect(marks(c)).toEqual([AUTO]);
  expect(Object.keys(c.gets[0]!).sort()).toEqual(["accept", "connection", "host", "sec-fetch-dest", "sec-fetch-mode"]);
  // 戻っても、同じ path をもう一度開いても、送り直さない
  await page.goBack();
  await page.waitForTimeout(500);
  await page.goto(`${c.web}/`);
  await go(page, path);
  await expect(page).toHaveTitle("used");
  expect(c.posts).toHaveLength(1);
  const id = path.split("/").pop()!;
  for (const [where, text] of Object.entries(c.logs)) expect(text.includes(id), where).toBe(false);
});

test("許可の無い接続では、今までどおり button を押す", async ({ page, chain: c }, info) => {
  await onWeb(page, c);
  await go(page, await c.register("off"));
  await expect(page).toHaveTitle("form");
  if (process.env.MCP_AUTH_SHOTS) await page.screenshot({ path: `${process.env.MCP_AUTH_SHOTS}/${info.project.name}-manual-form.png` });
  await byHand(page, c);
  expect(marks(c)).not.toContain(AUTO);
});

test("60 秒を過ぎた後は、button を押す", async ({ page, chain: c }) => {
  await onWeb(page, c);
  const path = await c.register("on");
  c.clock.skip = 60_000;
  await go(page, path);
  await byHand(page, c);
  expect(marks(c)).not.toContain(AUTO);
});

test("別の利用者が開くと、button を押す", async ({ page, chain: c }) => {
  await onWeb(page, c, "bob@example.test");
  await go(page, await c.register("on"));
  await byHand(page, c);
  expect(marks(c)).not.toContain(AUTO);
});

test("別の site からの link と、住所の直接の入力では、button を押す", async ({ page, chain: c }) => {
  for (const from of [`${c.to.replace("127.0.0.1", "localhost")}/`, null]) {
    await onWeb(page, c);
    const path = await c.register("on");
    if (from) {
      await page.goto(from);
      await go(page, c.web + path);
    } else await page.goto(c.web + path);
    await byHand(page, c);
    expect(marks(c)).not.toContain(AUTO);
  }
});

for (const how of ["iframe", "fetch"] as const)
  test(`${how} で読む要求は断り、form も許可も使わない`, async ({ page, chain: c }) => {
    await onWeb(page, c);
    const path = await c.register("on");
    await page.evaluate(
      ([kind, url]) => {
        if (kind === "iframe") document.body.append(Object.assign(document.createElement("iframe"), { src: url }));
        else void fetch(url!);
      },
      [how, path],
    );
    await page.waitForTimeout(1000);
    expect([c.gets.length, c.posts.length]).toEqual([0, 0]);
    // 本当の移動は、その後でも自動になる
    await go(page, path);
    await expect(page).toHaveTitle("provider");
    expect([marks(c), c.posts.length]).toEqual([[AUTO], 1]);
  });

for (const [kind, what] of [["evil", "MCP server が自分で許した別の script"], ["extra", "固定の script に混ぜた他の script"], ["dest", "許可に無い宛先"]] as const)
  test(`${what} では、どの script も動かない`, async ({ page, chain: c }) => {
    await onWeb(page, c);
    c.mode.page = kind;
    await go(page, await c.register("on"));
    if (kind === "dest") {
      await expect(page).toHaveTitle("form");
      await page.waitForTimeout(500);
      expect(c.posts).toHaveLength(0);
      expect(new URL(page.url()).origin).toBe(c.web);
    } else await byHand(page, c);
  });
