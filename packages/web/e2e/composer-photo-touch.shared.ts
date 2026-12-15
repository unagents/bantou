// Photos in the composer on touch / small visible heights: the middle of a photo always opens it, × (a 44px hit area at the corner) removes only that one,
// a failure shows its whole reason once under the row with a 44px retry for all, the large view stays inside the visual viewport.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession, submit } from "./conversation-session.shared";
import { resetVisual, setVisual } from "./viewport-fit.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const files = [1, 2, 3].map((i) => ({ name: `p${i}.png`, mimeType: "image/png", buffer: png }));
const LONG = "保存できなかった（e2e）";

async function setup(page: Page, stack: Parameters<typeof putConversationSession>[0], state: { fail: boolean; n: number }) {
  putConversationSession(stack);
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.route("**/api/sessions/*/attachments", async (r) => {
    const n = ++state.n;
    if (state.fail) return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: LONG }) });
    await r.fulfill({ json: { saved: [`/saved/up${n}.png`], errors: [], attached: [{ id: `up${n}.png`, name: "p.png" }] } });
  });
  await page.route("**/api/sessions/*/attachments/*", (r) => (r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "image/png", body: png }) : r.fallback()));
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
}
const inside = (b: { x: number; y: number; width: number; height: number } | null, v: { top: number; h: number; w: number }) =>
  !!b && b.x >= -0.5 && b.y >= v.top - 0.5 && b.x + b.width <= v.w + 0.5 && b.y + b.height <= v.top + v.h + 0.5;

export function photoTouchTests(vp: { width: number; height: number }, touch: boolean) {
  test.describe(`composer photo ${touch ? "touch" : "mouse"} ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    const visualH = touch && vp.height >= 800 ? vp.height - 400 : vp.height;
    const act = (loc: ReturnType<Page["getByTestId"]>, position?: { x: number; y: number }) => (touch ? loc.tap({ position }) : loc.click({ position }));
    const mid = async (loc: ReturnType<Page["getByTestId"]>) => {
      const b = (await loc.boundingBox())!;
      return { x: b.width / 2, y: b.height / 2 };
    };

    test("middle opens (inside the visible area), × removes only one, send stays reachable", async ({ page, stack }) => {
      await setup(page, stack, { fail: false, n: 0 });
      if (visualH !== vp.height) await setVisual(page, visualH);
      await page.getByTestId("composer-attach").click();
      await page.getByTestId("attach-file-input").setInputFiles(files);
      const photos = page.getByTestId("composer-attachment-image");
      await expect(photos).toHaveCount(3);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      const boxes = await photos.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
      for (const b of boxes) expect(b.width).toBeGreaterThanOrEqual(56);
      const rm = page.getByTestId("composer-attachment-remove");
      const rb = await rm.first().boundingBox();
      expect(rb!.width).toBeGreaterThanOrEqual(44);
      expect(rb!.height).toBeGreaterThanOrEqual(44);
      // the × hit area stays out of the middle 50% of its photo and out of the next photo's middle
      const rb0 = rb!;
      const p0 = boxes[0]!;
      const c = { x0: p0.x + p0.width / 4, x1: p0.x + (p0.width * 3) / 4, y0: p0.y + p0.height / 4, y1: p0.y + (p0.height * 3) / 4 };
      expect(rb0.x >= c.x1 - 0.5 || rb0.y + rb0.height <= c.y0 + 0.5).toBe(true);
      if ((await page.getByTestId("composer-send").count()) > 0) {
        const sb = (await page.getByTestId("composer-send").boundingBox())!;
        expect(inside(sb, { top: 0, h: visualH, w: vp.width })).toBe(true);
      }
      // middle → large view
      await act(photos.nth(1), await mid(photos.nth(1)));
      const big = page.getByTestId("composer-image-big");
      await expect(big).toBeVisible();
      await expect(page.getByTestId("composer-attachment")).toHaveCount(3);
      const vv = await page.evaluate(() => ({ top: window.visualViewport!.offsetTop, h: window.visualViewport!.height, w: window.visualViewport!.width }));
      expect(inside(await page.getByTestId("image-big-img").boundingBox(), vv)).toBe(true);
      const cb = page.getByTestId("composer-image-big-close");
      expect(inside(await cb.boundingBox(), vv)).toBe(true);
      const cbb = (await cb.boundingBox())!;
      expect(cbb.width).toBeGreaterThanOrEqual(44);
      expect(cbb.height).toBeGreaterThanOrEqual(44);
      await act(cb);
      await expect(big).toHaveCount(0);
      // × removes only the second
      await act(rm.nth(1));
      await expect(page.getByTestId("composer-attachment")).toHaveCount(2);
      await expect(page.getByTestId("composer-image-big")).toHaveCount(0);
      await page.getByTestId("composer-input").fill("文");
      await expect(page.getByTestId("composer-input")).toHaveValue("文");
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
      expect(stack.sendMessageAttachments[0]).toHaveLength(2);
      await resetVisual(page);
    });

    test("a failure shows the whole reason once; retry (44px) retries all and sends", async ({ page, stack }) => {
      const state = { fail: true, n: 0 };
      await setup(page, stack, state);
      if (visualH !== vp.height) await setVisual(page, visualH);
      await page.getByTestId("composer-attach").click();
      await page.getByTestId("attach-file-input").setInputFiles(files);
      const err = page.getByTestId("composer-attachment-error");
      await expect(err).toHaveCount(1);
      await expect(page.getByTestId("composer-attachment-failed")).toHaveCount(3);
      await expect(err).toContainText("画像を送れなかった（HTTP 500）。もう一度付けてください");
      const fits = await err.locator("span").evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && getComputedStyle(e).textOverflow !== "ellipsis");
      expect(fits).toBe(true);
      expect(((await err.locator("span").innerText()).match(/HTTP 500/g) ?? []).length).toBe(1); // 3 photos, the same reason shown once
      const retry = page.getByTestId("composer-attachment-retry");
      expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const rbx = await retry.boundingBox();
      expect(inside(rbx, { top: 0, h: visualH, w: vp.width }), JSON.stringify(rbx)).toBe(true);
      state.fail = false;
      await act(retry);
      await expect(err).toHaveCount(0);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      await page.getByTestId("composer-input").fill("文");
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
      expect(stack.sendMessageAttachments[0]).toHaveLength(3);
      await resetVisual(page);
    });
  });
}

export function ipadInputFontTest(vp: { width: number; height: number }) {
  test.describe(`composer input font touch ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true });
    test("the composer input is 16px (no iOS zoom)", async ({ page, stack }) => {
      await setup(page, stack, { fail: false, n: 0 });
      const input = page.getByTestId("composer-input");
      expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(16);
    });
  });
}
