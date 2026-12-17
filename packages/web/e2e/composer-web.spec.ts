// 0.1.105: the rebuilt composer. Web version (the browser; Enter is a newline, the send button sends, the shape follows focus)
// and desktop version (?composer=desktop picks it: Enter sends, Shift+Enter is a newline, no send button).
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

async function open(page: Page, stack: Parameters<typeof putConversationSession>[0], variant?: "desktop") {
  putConversationSession(stack);
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.route("**/api/sessions/*/attachments", (r) => r.fulfill({ json: { saved: ["/saved/p.png"], errors: [] } }));
  await page.goto(`/s/${CONV}${variant ? `?composer=${variant}` : ""}`);
  const conv = page.getByTestId("conversation-session");
  const input = conv.getByTestId("composer-input");
  await expect(input).toBeVisible();
  return { conv, input, field: conv.getByTestId("composer-field"), clip: conv.getByTestId("composer-attach"), send: conv.getByTestId("composer-send") };
}
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
const box = async (l: Locator) => (await l.boundingBox())!;
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const sendReqs = (stack: { sendMessageRequests: unknown[] }) => stack.sendMessageRequests;

for (const vp of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`web version ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp });

    test("Enter and Shift+Enter and Ctrl+Enter are newlines and never send; the button sends once and then blurs (keyboard closes) and returns to one row on a touch device", async ({ page, stack }) => {
      const { input, field, send } = await open(page, stack);
      await expect(input).toHaveAttribute("enterkeyhint", "enter");
      await expect(input).toHaveAttribute("placeholder", "メッセージ");
      await input.click();
      await expect(input).toHaveAttribute("placeholder", "メッセージ（/ で command）");
      await page.keyboard.type("a");
      await page.keyboard.press("Enter");
      await page.keyboard.type("b");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("c");
      // 横長では Cmd/Ctrl+Enter で送る（enter-mode.spec.ts）。ここは縦長だけ
      if (vp.width < vp.height) await page.keyboard.press("ControlOrMeta+Enter");
      await expect(input).toHaveValue("a\nb\nc");
      expect(sendReqs(stack)).toEqual([]);
      await send.click();
      await expect.poll(() => sendReqs(stack)).toEqual([{ session: CONV, text: "a\nb\nc" }]);
      await expect(input).toHaveValue("");
      expect(await input.evaluate((el) => document.activeElement === el)).toBe(false);
      await expect(field).not.toHaveAttribute("data-expanded", "");
      await page.waitForTimeout(300);
      expect(sendReqs(stack).length).toBe(1);
      expect(await noSideScroll(page)).toBe(true);
    });

    test("empty and unfocused: one row, clip left and send right; focus: one text row with both in the lower row; blur when empty: back to one row", async ({ page, stack }) => {
      const { conv, input, field, clip, send } = await open(page, stack);
      await expect(send).toBeDisabled();
      const f0 = await box(field);
      const c0 = await box(clip);
      const s0 = await box(send);
      expect(c0.x + c0.width).toBeLessThanOrEqual((await box(input)).x + 1);
      expect(s0.x).toBeGreaterThanOrEqual((await box(input)).x + (await box(input)).width - 1);
      expect(Math.abs(c0.y - s0.y)).toBeLessThan(2);
      await input.click();
      await expect(field).toHaveAttribute("data-expanded", "");
      const i1 = await box(input);
      const c1 = await box(clip);
      const s1 = await box(send);
      expect(i1.height).toBeGreaterThanOrEqual(44);
      expect(i1.height).toBeLessThan(60);
      expect(c1.y).toBeGreaterThanOrEqual(i1.y + i1.height - 1);
      expect(Math.abs(c1.y - s1.y)).toBeLessThan(2);
      expect(c1.x).toBeLessThan(s1.x);
      expect(overlap(c1, i1) || overlap(s1, i1)).toBe(false);
      expect((await box(field)).height).toBeGreaterThan(f0.height);
      await blur(page);
      await expect(field).not.toHaveAttribute("data-expanded", "");
      expect(Math.abs((await box(field)).height - f0.height)).toBeLessThan(2);
      // text keeps it open after blur
      await input.fill("x");
      await blur(page);
      await expect(field).toHaveAttribute("data-expanded", "");
      await expect(send).toBeEnabled();
      for (const b of [await box(clip), await box(send)]) {
        expect(b.width).toBeGreaterThanOrEqual(44);
        expect(b.height).toBeGreaterThanOrEqual(44);
      }
      // gap to the conversation
      const gap = (await box(conv.getByTestId("composer-field"))).y - (await box(conv.getByTestId("conversation-scroller"))).y - (await box(conv.getByTestId("conversation-scroller"))).height;
      expect(gap).toBeGreaterThanOrEqual(vp.width > 1000 ? 16 : 12);
    });

    test("long text grows to the cap then scrolls inside; text never sits under a fab", async ({ page, stack }) => {
      const { input, clip, send } = await open(page, stack);
      await input.fill(Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
      const i = await box(input);
      expect(i.height).toBeLessThan(24 * 12 + 40);
      expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      expect(overlap(await box(clip), i) || overlap(await box(send), i)).toBe(false);
      expect(await noSideScroll(page)).toBe(true);
    });

    test("the send button does not take focus; a disabled one tells by colour; picking a file keeps the shape and attaches", async ({ page, stack }) => {
      const { input, field, clip, send } = await open(page, stack);
      const bgOff = await send.evaluate((el) => getComputedStyle(el).backgroundColor);
      await input.click();
      await input.fill("hi");
      const bgOn = await send.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(bgOn).not.toBe(bgOff);
      // pointerdown は止めない（止めると WebKit の tap で click が来ない）。focus を奪う mousedown だけ止める
      const prevented = await send.evaluate((el) => ["pointerdown", "mousedown"].map((t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })) === false));
      expect(prevented).toEqual([false, true]);
      await expect(input).toBeFocused();
      await input.fill("");
      await clip.click();
      await expect(page.getByTestId("attach-file-input")).toHaveCount(1);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await expect(field).toHaveAttribute("data-expanded", "");
      await expect(send).toBeEnabled();
      await send.click();
      await expect.poll(() => sendReqs(stack).length).toBe(1);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
    });

    test("the interrupt button stays while working and is not the send button", async ({ page, stack }) => {
      const { conv, send } = await open(page, stack);
      stack.conversationPush(CONV, { kind: "status", state: "running" });
      const stop = conv.getByTestId("composer-interrupt");
      await expect(stop).toBeEnabled();
      expect(overlap(await box(stop), await box(send))).toBe(false);
    });

    test("320px does not break", async ({ page, stack }) => {
      const { input, field, clip, send } = await open(page, stack);
      await page.setViewportSize({ width: 320, height: 700 });
      await input.click();
      await input.fill("hello");
      expect(await noSideScroll(page)).toBe(true);
      const f = await box(field);
      for (const b of [await box(clip), await box(send)]) {
        expect(b.x).toBeGreaterThanOrEqual(f.x);
        expect(b.x + b.width).toBeLessThanOrEqual(f.x + f.width + 0.5);
      }
    });
  });
}

test.describe("web version: IME", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("pressing send while composing sends the committed text once", async ({ page, stack, browserName }) => {
    test.skip(browserName === "webkit", "CDP (Input.imeSetComposition) is Chromium only");
    const { input, send } = await open(page, stack);
    await input.click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.insertText", { text: "あ" });
    await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
    await expect(input).toHaveValue("あにほん");
    await send.click();
    await expect.poll(() => sendReqs(stack)).toEqual([{ session: CONV, text: "あにほん" }]);
    await page.waitForTimeout(500);
    expect(sendReqs(stack).length).toBe(1);
  });
});

test.describe("web version: the conversation's end stays visible when the composer grows", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("at the bottom before focus, still at the bottom after", async ({ page, stack }) => {
    putConversationSession(stack);
    for (let i = 0; i < 30; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
    await page.goto(`/s/${CONV}`);
    const conv = page.getByTestId("conversation-session");
    const last = conv.getByTestId("message-assistant").filter({ hasText: "行 29" });
    await expect(last).toBeVisible();
    const sc = conv.getByTestId("conversation-scroller");
    await conv.getByTestId("composer-input").click();
    await conv.getByTestId("composer-input").fill("a\nb\nc\nd");
    await expect(last).toBeInViewport();
    expect((await box(last)).y + (await box(last)).height).toBeLessThanOrEqual((await box(sc)).y + (await box(sc)).height + 1);
    await conv.getByTestId("composer-input").fill("");
    await blur(page);
    await expect(last).toBeInViewport();
  });
});

test.describe("desktop version", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("Enter sends, Shift+Enter is a newline, no send button, the clip is inside the frame and off the text", async ({ page, stack }) => {
    const { input, field, clip, send } = await open(page, stack, "desktop");
    await expect(send).toHaveCount(0);
    await expect(input).toHaveAttribute("placeholder", /Shift\+Enter/);
    await input.click();
    await page.keyboard.type("a");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("b");
    await expect(input).toHaveValue("a\nb");
    expect(sendReqs(stack)).toEqual([]);
    const f = await box(field);
    const c = await box(clip);
    expect(c.x).toBeGreaterThanOrEqual(f.x);
    expect(c.x + c.width).toBeLessThanOrEqual(f.x + f.width);
    expect(c.y).toBeGreaterThanOrEqual(f.y);
    expect(c.y + c.height).toBeLessThanOrEqual(f.y + f.height);
    expect(overlap(c, await box(input))).toBe(false);
    await page.keyboard.press("Enter");
    await expect.poll(() => sendReqs(stack)).toEqual([{ session: CONV, text: "a\nb" }]);
    await expect(input).toHaveValue("");
    expect(await noSideScroll(page)).toBe(true);
  });
  test("attaching an image works; the interrupt button shows", async ({ page, stack }) => {
    const { conv, input, clip } = await open(page, stack, "desktop");
    await clip.click();
    await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
    await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    await input.press("Enter");
    await expect.poll(() => sendReqs(stack).length).toBe(1);
    stack.conversationPush(CONV, { kind: "status", state: "running" });
    await expect(conv.getByTestId("status-interrupt")).toBeVisible();
  });
});

/** WCAG contrast of two sRGB triples. */
const ratio = (a: number[], b: number[]) => {
  const lum = (c: number[]) => {
    const f = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * f[0]! + 0.7152 * f[1]! + 0.0722 * f[2]!;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const LONG = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");

test.describe("web version: long text keeps the send button reachable at any height", () => {
  for (const vp of [{ width: 390, height: 400 }, { width: 390, height: 320 }, { width: 844, height: 390 }]) {
    test(`${vp.width}x${vp.height}`, async ({ page, stack }) => {
      await page.setViewportSize(vp);
      const { conv, input, field, send } = await open(page, stack);
      await input.click();
      await input.fill(LONG);
      await expect(send).toBeEnabled();
      const b = await box(send);
      console.log(`long text ${vp.width}x${vp.height}: send=${JSON.stringify(b)} input=${JSON.stringify(await box(input))} scroller=${JSON.stringify(await box(conv.getByTestId("conversation-scroller")))}`);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height).toBeLessThanOrEqual(vp.height);
      expect(b.x + b.width).toBeLessThanOrEqual(vp.width);
      expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      expect((await box(input)).height).toBeLessThanOrEqual(10 * 24 + 24 + 1);
      expect((await box(conv.getByTestId("conversation-scroller"))).height).toBeGreaterThanOrEqual(24);
      expect(overlap(b, await box(input))).toBe(false);
      const f = await box(field);
      expect(f.y + f.height).toBeLessThanOrEqual(vp.height);
      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="composer-send"]') !== null, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
      expect(hit).toBe(true);
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await expect.poll(() => sendReqs(stack).length).toBe(1);
    });
  }
});

test.describe("web version: back to one row", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("type -> send -> blur, and type -> clear -> blur, return to the opening height", async ({ page, stack }) => {
    const { input, field } = await open(page, stack);
    const h0 = (await box(field)).height;
    const i0 = (await box(input)).height;
    expect(h0).toBeCloseTo(58, 0);
    await input.click();
    await page.keyboard.type("abc");
    await page.locator("[data-testid=composer-send]").click();
    await expect.poll(() => sendReqs(stack).length).toBe(1);
    await expect(input).toHaveValue("");
    await blur(page);
    await expect(field).not.toHaveAttribute("data-expanded", "");
    await expect.poll(async () => (await box(field)).height).toBeCloseTo(h0, 0);
    expect((await box(input)).height).toBeCloseTo(i0, 0);
    await input.click();
    await page.keyboard.type("abc\ndef");
    await input.fill("");
    await blur(page);
    await expect.poll(async () => (await box(field)).height).toBeCloseTo(h0, 0);
    expect((await box(input)).height).toBeCloseTo(i0, 0);
  });
});

test.describe("web version: one-row details", () => {
  for (const width of [320, 360]) {
    test(`${width}px: the placeholder is one line, the buttons are centred, the send colour has contrast 3+`, async ({ page, stack }) => {
      await page.setViewportSize({ width, height: 700 });
      const { input, field, clip, send } = await open(page, stack);
      expect((await box(field)).height).toBeCloseTo(58, 0);
      expect(await input.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      const f = await box(field);
      const s = await box(send);
      const c = await box(clip);
      expect(Math.abs(s.y - f.y - (f.y + f.height - s.y - s.height))).toBeLessThanOrEqual(1);
      expect(Math.abs(c.y - f.y - (f.y + f.height - c.y - c.height))).toBeLessThanOrEqual(1);
      await input.fill("x");
      // computed colours may be oklch(): let a canvas turn them into sRGB
      const [bg, fg, ground] = await send.evaluate((el) => {
        const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const rgb = (c: string) => {
          cv.clearRect(0, 0, 1, 1);
          cv.fillStyle = c;
          cv.fillRect(0, 0, 1, 1);
          return Array.from(cv.getImageData(0, 0, 1, 1).data.slice(0, 3));
        };
        return [rgb(getComputedStyle(el).backgroundColor), rgb(getComputedStyle(el).color), rgb(getComputedStyle(el.parentElement!).backgroundColor)];
      });
      console.log(`send contrast: icon/bg=${ratio(fg!, bg!).toFixed(2)} bg/ground=${ratio(bg!, ground!).toFixed(2)}`);
      expect(ratio(fg!, bg!)).toBeGreaterThanOrEqual(3);
      expect(ratio(bg!, ground!)).toBeGreaterThanOrEqual(3);
    });
  }
});

for (const [name, vp, variant] of [["web", { width: 390, height: 844 }, undefined], ["desktop", { width: 1440, height: 900 }, "desktop" as const]] as const) {
  test.describe(`${name} version: attachment chips sit inside the frame above the text`, () => {
    test.use({ viewport: vp });
    test("several images wrap or scroll inside the frame", async ({ page, stack }) => {
      const { input, field } = await open(page, stack, variant);
      for (let n = 0; n < 4; n++) {
        await page.getByTestId("composer-attach").click();
        await page.getByTestId("attach-file-input").setInputFiles({ name: `long-image-name-${n}.png`, mimeType: "image/png", buffer: png });
        await page.waitForTimeout(100);
      }
      const chips = page.getByTestId("composer-attachment");
      await expect.poll(() => chips.count()).toBeGreaterThan(0);
      const f = await box(field);
      const i = await box(input);
      const list = await box(page.getByTestId("composer-attachments"));
      expect(list.x).toBeGreaterThanOrEqual(f.x);
      expect(list.x + list.width).toBeLessThanOrEqual(f.x + f.width + 0.5);
      expect(list.y).toBeGreaterThanOrEqual(f.y);
      expect(list.y + list.height).toBeLessThanOrEqual(i.y + 1);
      expect(await noSideScroll(page)).toBe(true);
    });
  });
}

test.describe("touch devices stay the web version at any width", () => {
  test.use({ viewport: { width: 1180, height: 820 } });
  test("1180x820 touch is the web version", async ({ page, stack }) => {
    const { field, send } = await open(page, stack);
    await expect(field).toHaveAttribute("data-variant", "web");
    await expect(send).toHaveCount(1);
  });
});

test.describe("desktop version: back to the opening height after sending", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("type -> Enter returns the frame to its first height", async ({ page, stack }) => {
    const { input, field } = await open(page, stack, "desktop");
    const h0 = (await box(field)).height;
    await input.click();
    await page.keyboard.type("a");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("b");
    expect((await box(field)).height).toBeGreaterThan(h0);
    await page.keyboard.press("Enter");
    await expect.poll(() => sendReqs(stack).length).toBe(1);
    await blur(page);
    await expect.poll(async () => (await box(field)).height).toBeCloseTo(h0, 0);
  });
});
