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
  const shot = async (n: string) => {
    if (process.env.MCP_AUTH_SHOTS) await page.screenshot({ path: `${process.env.MCP_AUTH_SHOTS}/${info.project.name}-${n}.png` });
  };
  await page.goto(`${chain.web}${chain.prefix}/credential/form/${FORM_ID}`);
  await shot("1-form");
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page).toHaveTitle("provider");
  expect(chain.posted).toEqual([`manifest=${FIELD}`]);
  await shot("2-provider");
  await page.getByRole("link", { name: "同意する" }).click();
  await expect(page).toHaveTitle("done");
  expect(page.url()).toBe(`${chain.web}${chain.prefix}/credential/callback?code=${CODE}&state=${STATE}`);
  await shot("3-callback");
  await context.close();
});

test("#286: a page without its own CSP runs no script and cannot post to the Web's API", async ({ browser }, info) => {
  const context = await browser.newContext({ ...info.project.use, extraHTTPHeaders: chain.headers });
  const page = await context.newPage();
  await page.goto(`${chain.web}${chain.prefix}/credential/form/EVIL`);
  await expect(page).toHaveTitle("evil");
  const answer = page.waitForResponse((r) => r.url().includes("/api/rpc/"));
  await page.getByRole("button", { name: "送る" }).click();
  expect((await answer).status()).toBe(403);
  await context.close();
});
