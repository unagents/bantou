// Very low visible heights: the send button and the clip row are always visible and tappable; photos + failure live in one vertical scroll area.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession, submit } from "./conversation-session.shared";
import { resetVisual, setVisual } from "./viewport-fit.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const files = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `p${i + 1}.png`, mimeType: "image/png", buffer: png }));
const LONG_TEXT = "長い文です。".repeat(60);

type Box = { x: number; y: number; width: number; height: number };
const inside = (b: Box | null, h: number, w: number) => !!b && b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= w + 0.5 && b.y + b.height <= h + 0.5;

async function open(page: Page, stack: Parameters<typeof putConversationSession>[0], state: { fail: boolean; n: number }) {
  putConversationSession(stack);
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.route("**/api/sessions/*/attachments", async (r) => {
    const n = ++state.n;
    if (state.fail) return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "保存できなかった（e2e）" }) });
    await r.fulfill({ json: { saved: [`/saved/up${n}.png`], errors: [], attached: [{ id: `up${n}.png`, name: "p.png" }] } });
  });
  await page.route("**/api/sessions/*/attachments/*", (r) => (r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "image/png", body: png }) : r.fallback()));
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

for (const vp of [{ width: 390, height: 320 }, { width: 390, height: 400 }, { width: 844, height: 170 }, { width: 844, height: 200 }, { width: 844, height: 225 }, { width: 844, height: 240 }, { width: 844, height: 260 }, { width: 844, height: 305 }, { width: 844, height: 390 }]) {
  test.describe(`composer tiny height ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true });
    const reach = async (page: Page) => {
      const send = await page.getByTestId("composer-send").boundingBox();
      const clip = await page.getByTestId("composer-attach").boundingBox();
      expect(inside(send, vp.height, vp.width), `send ${JSON.stringify(send)}`).toBe(true);
      expect(inside(clip, vp.height, vp.width), `clip ${JSON.stringify(clip)}`).toBe(true);
    };

    test("text only", async ({ page, stack }) => {
      await open(page, stack, { fail: false, n: 0 });
      await page.getByTestId("composer-input").fill("文だけ");
      await reach(page);
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
    });

    test("one photo", async ({ page, stack }) => {
      await open(page, stack, { fail: false, n: 0 });
      await page.getByTestId("composer-attach").tap();
      await page.getByTestId("attach-file-input").setInputFiles(files(1));
      await expect(page.getByTestId("composer-attachment-image")).toHaveCount(1);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      await page.getByTestId("composer-input").fill("文");
      await reach(page);
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
    });

    test("3 photos + a failure + a long text", async ({ page, stack }) => {
      const state = { fail: true, n: 0 };
      await open(page, stack, state);
      await page.getByTestId("composer-attach").tap();
      await page.getByTestId("attach-file-input").setInputFiles(files(3));
      await expect(page.getByTestId("composer-attachment-failed")).toHaveCount(3);
      await page.getByTestId("composer-input").fill(LONG_TEXT);
      await reach(page);
      const top = page.getByTestId("composer-top");
      const tb = (await top.boundingBox())!;
      const one = (await page.getByTestId("composer-input").boundingBox())!;
      expect(one.height).toBeGreaterThanOrEqual(24);
      if (tb.height < 24) {
        // 決め（O4）: 足りない高さでは写真の列を 0px にし、クリップの上の枚数の印で付いている事を示す。送信・クリップは reach で確認済み。
        expect(tb.height).toBe(0);
        await expect(page.getByTestId("composer-attach-count")).toHaveText("3");
        return;
      }
      expect(tb.height).toBeGreaterThanOrEqual(24);
      const rm = (await page.getByTestId("composer-attachment-remove").first().boundingBox())!;
      expect(rm.width).toBeGreaterThanOrEqual(44);
      expect(rm.height).toBeGreaterThanOrEqual(44);
      const retry = page.getByTestId("composer-attachment-retry");
      await retry.scrollIntoViewIfNeeded();
      expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      state.fail = false;
      await retry.tap();
      await expect(page.getByTestId("composer-attachment-error")).toHaveCount(0);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      await reach(page);
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
      await resetVisual(page).catch(() => {});
    });
  });
}

// unchanged-rect probe for the roomy sizes: prints the rects (compared before / after by hand)
for (const [vp, kb] of [[{ width: 320, height: 568 }, 0], [{ width: 390, height: 844 }, 400], [{ width: 1180, height: 820 }, 400]] as const) {
  test.describe(`composer roomy rects ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true });
    test("rects", async ({ page, stack }) => {
      await open(page, stack, { fail: true, n: 0 });
      if (kb) await setVisual(page, vp.height - kb);
      await page.getByTestId("composer-attach").tap();
      await page.getByTestId("attach-file-input").setInputFiles(files(3));
      await expect(page.getByTestId("composer-attachment-failed")).toHaveCount(3);
      await page.getByTestId("composer-input").fill(LONG_TEXT);
      const r = async (id: string) => {
        const b = await page.getByTestId(id).first().boundingBox();
        return b ? [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10).join(",") : "none";
      };
      const view = await page.getByTestId("conversation-view").first().boundingBox();
      console.log(`RECTS ${vp.width}x${vp.height}+${kb} view=${Math.round(view?.height ?? -1)} send=${await r("composer-send")} clip=${await r("composer-attach")} input=${await r("composer-input")} img=${await r("composer-attachment-image")} retry=${await r("composer-attachment-retry")}`);
    });
  });
}
