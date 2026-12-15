// (shared by composer-session-switch.spec.ts at 390px and pc-composer-session-switch.spec.ts at 1440px)
// The composer's draft (text, attachments) belongs to its session: switching sessions never carries it, going back brings it back,
// and a send / upload that was started in one session ends in that session. Also: typing during a send survives it.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession, submit } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const OTHER = "beta";

async function setup(page: Page, stack: Parameters<typeof putConversationSession>[0], delay = { send: 0, upload: 0 }) {
  putConversationSession(stack);
  stack.conversations[OTHER] = [];
  stack.center.tools.set("session_list", [
    { name: CONV, state: "connected", view: "conversation" },
    { name: OTHER, state: "connected", view: "conversation" },
  ]);
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.route("**/api/sessions/*/attachments", async (r) => {
    if (delay.upload) await new Promise((res) => setTimeout(res, delay.upload));
    await r.fulfill({ json: { saved: ["/saved/p.png"], errors: [], attached: [{ id: "p.png", name: "p.png" }] } });
  });
  await page.route("**/graphql", async (r) => {
    if (delay.send && (r.request().postData() ?? "").includes("sendMessage(")) await new Promise((res) => setTimeout(res, delay.send));
    await r.continue();
  });
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
}
/** The web version shows the send in flight on the button; the desktop version has none, so just give the request a moment to start. */
async function waitBusy(page: Page) {
  const send = page.getByTestId("composer-send");
  if ((await send.count()) > 0) await expect(send).toHaveAttribute("aria-busy", "true");
  else await page.waitForTimeout(150);
}
/** Opens a session from the list (PC: the side list; phone: back to the list first). */
async function go(page: Page, name: string) {
  const back = page.getByTestId("web-back");
  if (await back.first().isVisible().catch(() => false)) await back.first().click();
  const row = page.locator(`[data-testid="side-row"][data-name="${name}"]`);
  const link = row.getByTestId("side-link");
  await ((await link.count()) > 0 ? link : row).click();
  await expect(page).toHaveURL(new RegExp(`/s/${name}$`));
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

export function switchTests(vp: { width: number; height: number }) {
  test.describe(`session switch ${vp.width}px`, () => {
    test.use({ viewport: vp });

    test("the draft and attachments stay with their session", async ({ page, stack }) => {
      await setup(page, stack);
      const input = page.getByTestId("composer-input");
      await input.fill("A の下書き");
      await page.getByTestId("composer-attach").click();
      await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await go(page, OTHER);
      await expect(page.getByTestId("composer-input")).toHaveValue("");
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toHaveValue("");
      await page.getByTestId("composer-input").fill("B の下書き");
      await go(page, CONV);
      await expect(page.getByTestId("composer-input")).toHaveValue("A の下書き");
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await go(page, OTHER);
      await expect(page.getByTestId("composer-input")).toHaveValue("B の下書き");
      expect(stack.sendMessageRequests).toEqual([]);
    });

    test("a send in flight ends in its own session; text typed during it stays", async ({ page, stack }) => {
      await setup(page, stack, { send: 1200, upload: 0 });
      const input = page.getByTestId("composer-input");
      await input.fill("送る文");
      await submit(page);
      await waitBusy(page);
      await go(page, OTHER);
      await page.getByTestId("composer-input").fill("B の文");
      await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: "送る文" }]);
      await page.waitForTimeout(1500);
      await expect(page.getByTestId("composer-input")).toHaveValue("B の文");
      await go(page, CONV);
      await expect(page.getByTestId("composer-input")).toHaveValue("");
    });

    test("text typed while sending is kept after the send succeeds", async ({ page, stack }) => {
      await setup(page, stack, { send: 1200, upload: 0 });
      const input = page.getByTestId("composer-input");
      await input.fill("送る文");
      await submit(page);
      await waitBusy(page);
      await input.press("End");
      await page.keyboard.type("+足した");
      await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: "送る文" }]);
      if ((await page.getByTestId("composer-send").count()) > 0) await expect(page.getByTestId("composer-send")).not.toHaveAttribute("aria-busy", "true");
      await expect(input).toHaveValue("+足した");
    });

    test("an upload in flight lands in its own session", async ({ page, stack }) => {
      await setup(page, stack, { send: 0, upload: 1200 });
      await page.getByTestId("composer-attach").click();
      await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await go(page, OTHER);
      await page.waitForTimeout(1600);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await go(page, CONV);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    });

    test("a locked session: the send button is disabled; buttons are 44px+ and fit", async ({ page, stack }) => {
      await setup(page, stack);
      stack.center.tools.set("session_list", [
        { name: CONV, state: "connected", view: "conversation", inputLocked: true },
        { name: OTHER, state: "connected", view: "conversation" },
      ]);
      await page.reload();
      const hasSend = (await page.getByTestId("composer-send").count()) > 0;
      if (hasSend) await expect(page.getByTestId("composer-send")).toBeDisabled();
      for (const id of hasSend ? ["composer-send", "composer-attach"] : ["composer-attach"]) {
        const b = (await page.getByTestId(id).boundingBox())!;
        expect(b.width).toBeGreaterThanOrEqual(44);
        expect(b.height).toBeGreaterThanOrEqual(44);
      }
      for (const w of [390, 320]) {
        await page.setViewportSize({ width: w, height: 700 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      }
    });
  });
}
