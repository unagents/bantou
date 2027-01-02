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
  const answer = page.waitForResponse((r) => r.url().includes("/api/rpc/"));
  await page.getByRole("button", { name: "送る" }).click();
  expect((await answer).status()).toBe(403);
  await context.close();
});
