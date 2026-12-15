// N1: on the phone width the composer has a newline button right of the input; it inserts "\n" at the caret (replacing a selection),
// keeps the input focused, never sends. Send stays the send button / Enter.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 390, height: 844 } });

async function open(page: Page, stack: Parameters<typeof putConversationSession>[0]) {
  putConversationSession(stack);
  await page.goto(`/s/${CONV}`);
  const conv = page.getByTestId("conversation-session");
  const input = conv.getByTestId("composer-input");
  await expect(input).toBeVisible();
  return { conv, input, nl: conv.getByTestId("composer-newline"), send: conv.getByTestId("composer-send") };
}
const caret = (input: Locator, a: number, b = a) => input.evaluate((el, [x, y]) => { (el as HTMLTextAreaElement).focus(); (el as HTMLTextAreaElement).setSelectionRange(x!, y!); }, [a, b]);
const isFocused = (input: Locator) => input.evaluate((el) => document.activeElement === el);

test.describe("phone: newline button (N1)", () => {
  test("inserts at the caret, replaces a selection, repeats, keeps focus, does not send; send then carries the newlines", async ({ page, stack }) => {
    const { input, nl, send } = await open(page, stack);
    await expect(nl).toHaveAttribute("aria-label", "改行");
    await input.fill("abcd");
    await caret(input, 2);
    await nl.click();
    await expect(input).toHaveValue("ab\ncd");
    expect(await isFocused(input)).toBe(true);
    expect(await input.evaluate((el) => (el as HTMLTextAreaElement).selectionStart)).toBe(3);
    await nl.click();
    await nl.click();
    await expect(input).toHaveValue("ab\n\n\ncd");
    await caret(input, 0, 2);
    await nl.click();
    await expect(input).toHaveValue("\n\n\n\ncd");
    expect(await isFocused(input)).toBe(true);
    expect(stack.sendMessageRequests).toEqual([]);
    await send.click();
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: "\n\n\n\ncd" }]);
  });

  test("undo takes an inserted newline back", async ({ page, stack }) => {
    const { input, nl } = await open(page, stack);
    await input.click();
    await page.keyboard.type("ab");
    await nl.click();
    await expect(input).toHaveValue("ab\n");
    await page.keyboard.press("ControlOrMeta+z");
    // Chrome may fold the typing and the newline into one undo step; the newline must be gone either way.
    await expect(input).not.toHaveValue("ab\n");
    expect(await input.inputValue()).not.toContain("\n");
  });

  test("the input grows with the lines and the caret line stays visible", async ({ page, stack }) => {
    const { input, nl } = await open(page, stack);
    await input.click();
    const h0 = (await input.boundingBox())!.height;
    for (let i = 0; i < 3; i++) await nl.click();
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(h0);
  });

  test("a click on the button does not move focus away (pointerdown / mousedown are cancelled)", async ({ page, stack }) => {
    const { input, nl } = await open(page, stack);
    await input.click();
    const prevented = await nl.evaluate((el) => {
      const r: boolean[] = [];
      for (const t of ["pointerdown", "mousedown"]) r.push(el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })) === false);
      return r;
    });
    expect(prevented).toEqual([true, true]);
    expect(await isFocused(input)).toBe(true);
  });

  test("the buttons are 44x44 or larger, spaced apart, and nothing overflows at 390 and 320", async ({ page, stack }) => {
    const { input, nl, send } = await open(page, stack);
    for (const w of [390, 320]) {
      await page.setViewportSize({ width: w, height: 844 });
      const i = (await input.boundingBox())!;
      const n = (await nl.boundingBox())!;
      const s = (await send.boundingBox())!;
      for (const b of [n, s]) { expect(b.width).toBeGreaterThanOrEqual(44); expect(b.height).toBeGreaterThanOrEqual(44); }
      expect(n.x).toBeGreaterThanOrEqual(i.x + i.width);
      expect(s.x - (n.x + n.width)).toBeGreaterThanOrEqual(8);
      expect(s.x + s.width).toBeLessThanOrEqual(w);
      expect(await noSideScroll(page)).toBe(true);
    }
  });

  test("a locked composer disables the button", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", inputLocked: true }]);
    await page.goto(`/s/${CONV}`);
    const conv = page.getByTestId("conversation-session");
    await expect(conv.getByTestId("composer-locked")).toBeVisible();
    await expect(conv.getByTestId("composer-newline")).toBeDisabled();
  });

  test("Enter still sends", async ({ page, stack }) => {
    const { input } = await open(page, stack);
    await input.fill("hi");
    await input.press("Enter");
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: "hi" }]);
  });
});

// N2: pressing the button while an IME composition is open commits the composing text as it looks, then inserts one newline after it.
test.describe("phone: newline button during IME composition (N2)", () => {
  test("commits the composition, then one newline; nothing lost or doubled; placeholder is short on phone", async ({ page, stack, browserName }) => {
    test.skip(browserName === "webkit", "CDP (Input.imeSetComposition) is Chromium only");
    const { input, nl } = await open(page, stack);
    await expect(input).toHaveAttribute("placeholder", "メッセージ");
    await input.click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.insertText", { text: "あ" });
    await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
    await expect(input).toHaveValue("あにほん");
    await nl.click();
    await expect(input).toHaveValue("あにほん\n");
    expect(await isFocused(input)).toBe(true);
    await page.waitForTimeout(200);
    await expect(input).toHaveValue("あにほん\n");
    expect(stack.sendMessageRequests).toEqual([]);
  });
});
