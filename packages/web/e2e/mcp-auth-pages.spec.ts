import { expect, test } from "@playwright/test";
import { CODE, FIELD, FORM_ID, STATE, startChain, type Chain } from "../test/server/utils/mcp-auth-chain";

// #286: a phone goes from the form to the provider and back to the callback, all through the Web's own guarded address. Everything
// behind it is synthetic (no Superbash, no GitHub). MCP_AUTH_SHOTS=<dir> keeps the screens.
let chain: Chain;
test.beforeAll(async () => {
  chain = await startChain();
});
test.afterAll(async () => chain?.close());

test("#286: form, consent and callback on a phone", async ({ browser }, info) => {
  const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: chain.headers });
  const page = await context.newPage();
  const shot = async (n: string, of = page) => {
    if (process.env.MCP_AUTH_SHOTS) await of.screenshot({ path: `${process.env.MCP_AUTH_SHOTS}/${info.project.name}-${n}.png` });
  };
  await page.goto(`${chain.web}${chain.prefix}/credential/form/${FORM_ID}`);
  await shot("1-form");
  // the provider opens in a tab of its own; the page of the form stays
  const [provider] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "次へ" }).click()]);
  await expect(provider).toHaveTitle("provider");
  await expect(page).toHaveTitle("form");
  expect(chain.posted).toEqual([`manifest=${FIELD}`]);
  await shot("2-provider", provider);
  await provider.getByRole("link", { name: "同意する" }).click();
  await expect(provider).toHaveTitle("done");
  expect(provider.url()).toBe(`${chain.web}${chain.prefix}/credential/callback?code=${CODE}&state=${STATE}`);
  await shot("3-callback", provider);
  await context.close();
});

test("#286: a page without its own CSP runs no script and sends no form", async ({ browser }, info) => {
  const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: chain.headers });
  const page = await context.newPage();
  const violations: string[] = [];
  const sent: string[] = [];
  page.on("console", (m) => violations.push(m.text()));
  page.on("request", (r) => sent.push(`${r.method()} ${new URL(r.url()).pathname}`));
  await page.goto(`${chain.web}${chain.prefix}/credential/form/EVIL`);
  await expect(page).toHaveTitle("evil");
  // `click` would wait for the navigation of the submit, which is blocked and never comes: a press at the place does not
  const box = (await page.getByRole("button", { name: "送る" }).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => violations.some((v) => v.includes("form-action"))).toBe(true);
  expect(sent.filter((s) => s.startsWith("POST"))).toEqual([]);
  await context.close();
});

test("#286: a page whose CSP names the Web itself still cannot use the Web's API", async ({ browser }, info) => {
  const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: chain.headers });
  const page = await context.newPage();
  await page.goto(`${chain.web}${chain.prefix}/credential/form/EVILSELF`);
  await expect(page).toHaveTitle("evil");
  const answer = context.waitForEvent("response", (r) => r.url().includes("/api/rpc/"));
  await page.getByRole("button", { name: "送る" }).click();
  expect((await answer).status()).toBe(403);
  await context.close();
});

test("#286: the Web's own page can show the form in a frame, another origin cannot, and the callback never is framed", async ({ browser }, info) => {
  const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: chain.headers });
  const framed = async (host: string, path: string) => {
    const page = await context.newPage();
    await page.goto(host);
    await page.evaluate((src) => {
      const f = document.createElement("iframe");
      f.sandbox.add("allow-forms", "allow-popups", "allow-popups-to-escape-sandbox");
      f.src = src;
      document.body.replaceChildren(f);
    }, chain.web + path);
    return { page, frame: page.frameLocator("iframe") };
  };
  const api = `${chain.web}/api/me`;
  const form = `${chain.prefix}/credential/form/FRAMED`;
  const own = await framed(api, form);
  await expect(own.frame.getByRole("button", { name: "次へ" })).toBeVisible();
  const [provider] = await Promise.all([context.waitForEvent("page"), own.frame.getByRole("button", { name: "次へ" }).click()]);
  await expect(provider).toHaveTitle("provider");
  await expect(own.frame.getByRole("button", { name: "次へ" })).toBeVisible();
  for (const [host, path] of [[`${chain.provider}/plain`, form], [api, `${chain.prefix}/credential/callback`]] as const) {
    const refused = context.waitForEvent("console", (m) => m.text().includes("frame-ancestors"));
    const { frame } = await framed(host, path);
    await refused;
    await expect(frame.locator("button, h1")).toHaveCount(0);
  }
  await context.close();
});
