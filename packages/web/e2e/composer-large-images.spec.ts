// Big photos (3MB, over the 192KiB part size) through the real bantou-web server + a 256KiB relay + the fake center:
// the composer uploads them in parts, shows progress, and a send pressed during the upload is one message with the photos.
// (The other composer specs fake the upload route in the browser; this one does not.)
import { randomBytes } from "node:crypto";
import { test as base, expect } from "./fixtures";
import { CONV, putConversationSession, submit } from "./conversation-session.shared";
import { centerKeepsImages, startRelay, type Relay } from "./relay.shared";
import { expectFits, resetVisual, setVisual } from "./viewport-fit.shared";

// a valid 1x1 PNG followed by random bytes (decoders stop at IEND), so the browser still draws it
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const big = (mb: number) => Buffer.concat([PNG, randomBytes(Math.round(mb * 1024 * 1024) - PNG.length)]);

const test = base.extend<{ relay: Relay; saved: ReturnType<typeof centerKeepsImages> }>({
  saved: async ({ stack }, use) => {
    const prev = { o: stack.center.override, g: stack.center.onGet };
    await use(centerKeepsImages(stack));
    stack.center.override = prev.o;
    stack.center.onGet = prev.g;
  },
  relay: async ({ stack, saved }, use) => {
    void saved;
    const relay = await startRelay(stack);
    await use(relay);
    await relay.close();
  },
});

const pick = async (page: import("@playwright/test").Page, n: number) => {
  await page.getByTestId("composer-attach").click();
  await page.getByTestId("attach-file-input").setInputFiles(Array.from({ length: n }, (_, i) => ({ name: `p${i}.png`, mimeType: "image/png", buffer: big(3) })));
};

async function open(page: import("@playwright/test").Page, stack: Parameters<typeof putConversationSession>[0], relay: Relay) {
  putConversationSession(stack);
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.goto(`${relay.base}/s/${CONV}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

for (const vp of [{ width: 390, height: 844 }, { width: 390, height: 400 }]) {
  test.describe(`large photos ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp });
    test("two 3MB photos + text, sent during the upload: one message, once, photos shown, still shown after reopening", async ({ page, stack, relay, saved }) => {
      await open(page, stack, relay);
      await pick(page, 2);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(2);
      await page.getByTestId("composer-input").fill("大きい写真 2 枚");
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length, { timeout: 45_000 }).toBe(1);
      await page.waitForTimeout(500);
      expect(stack.sendMessageRequests.length).toBe(1);
      expect(stack.sendMessageRequests[0]!.text).toBe("大きい写真 2 枚");
      expect(stack.sendMessageAttachments[0]).toHaveLength(2);
      expect(saved.size).toBe(2); // each photo reached the center once
      expect(relay.log.filter((l) => l.status === 0)).toEqual([]); // nothing was cut by the relay
      expect(relay.log.filter((l) => l.status >= 400)).toEqual([]);
      await expect(page.getByTestId("message-user-image")).toHaveCount(2);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await page.reload();
      await expect(page.getByTestId("message-user-image")).toHaveCount(2);
    });
  });
}

test.describe("large photos on a touch iPad (1180x820) with the keyboard", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
  test("the header is out, composer and send stay visible and tappable; the end of the conversation stays visible", async ({ page, stack, relay }) => {
    await open(page, stack, relay);
    await pick(page, 2);
    await expect(page.getByTestId("composer-attachment")).toHaveCount(2);
    await page.getByTestId("composer-input").fill(Array.from({ length: 30 }, (_, i) => `長い文の ${i} 行目`).join("\n"));
    await setVisual(page, 820 - 400, 0);
    await expect(page.getByTestId("kbd-collapse").first()).toHaveAttribute("data-hidden", "");
    await expectFits(page, '[data-testid="composer-field"]', 820 - 400, 0);
    const send = page.getByTestId("composer-send");
    const b = (await send.boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(-0.5);
    expect(b.y + b.height).toBeLessThanOrEqual(820 - 400 + 0.5);
    const tail = (await page.getByTestId("composer-input").boundingBox())!;
    const last = (await page.getByText("最初の応答").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(tail.y + 1); // the end of the conversation is above the composer, not under it
    // the conversation keeps one line (its window starts at the top of the screen, no header above): the last line's letters are seen
    await expect
      .poll(() =>
        page.getByText("最初の応答").last().evaluate((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          const t = r.getBoundingClientRect();
          const s = el.closest('[data-testid="conversation-scroller"]')!.getBoundingClientRect();
          return (Math.min(t.bottom, s.bottom) - Math.max(t.top, s.top)) / t.height;
        }),
      )
      .toBeGreaterThanOrEqual(0.8);
    await send.click(); // tappable (nothing covers it)
    await expect.poll(() => stack.sendMessageRequests.length, { timeout: 45_000 }).toBe(1);
    await resetVisual(page);
  });
});
