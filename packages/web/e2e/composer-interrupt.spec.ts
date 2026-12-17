// A-0109: the interrupt button lives in the composer's action row (web version), right before send. Only active while working.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { Stack } from "./stack";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

const TEMP = `${CONV}#temp`;
const OUT = process.env.A0109_OUT ?? "";
const box = async (l: Locator) => (await l.boundingBox())!;
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function open(page: Page, stack: Stack, row: Record<string, unknown> = {}) {
  putConversationSession(stack);
  stack.interruptRequests.length = 0;
  stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", ...row }, { name: "alpha", state: "connected" }]);
  await page.goto(`/s/${CONV}`);
  const conv = page.getByTestId("conversation-session");
  const input = conv.getByTestId("composer-input").filter({ visible: true });
  await expect(input).toBeVisible();
  return { conv, input, stop: conv.getByTestId("composer-interrupt").filter({ visible: true }), send: conv.getByTestId("composer-send").filter({ visible: true }), clip: conv.getByTestId("composer-attach").filter({ visible: true }) };
}

async function geometry(page: Page, stop: Locator, send: Locator, clip: Locator, input: Locator, w: number) {
  const s = await box(stop);
  const e = await box(send);
  const c = await box(clip);
  expect(s.width).toBeGreaterThanOrEqual(43.5);
  expect(s.height).toBeGreaterThanOrEqual(43.5);
  // right before send, with a gap wide enough not to press the other one
  expect(e.x - (s.x + s.width)).toBeGreaterThanOrEqual(12);
  expect(e.x - (s.x + s.width)).toBeLessThanOrEqual(16);
  expect(c.x).toBeGreaterThanOrEqual(-0.5);
  expect(e.x + e.width).toBeLessThanOrEqual(w + 0.5);
  expect(overlap(s, e) || overlap(s, c) || overlap(c, e)).toBe(false);
  expect(await noSideScroll(page)).toBe(true);
}

for (const [w, h] of [[320, 700], [390, 844], [820, 1180]] as const) {
  test.describe(`composer interrupt ${w}px`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("idle: disabled, nothing sent; working: enabled, one interrupt; done: disabled again; not in the band", async ({ page, stack }) => {
      const { conv, stop, send, clip, input } = await open(page, stack);
      await expect(stop).toBeVisible();
      await expect(stop).toBeDisabled();
      await expect(stop).toHaveAttribute("aria-disabled", "true");
      await expect(conv.getByTestId("status-interrupt")).toHaveCount(0);
      await stop.click({ force: true });
      await page.waitForTimeout(200);
      expect(stack.interruptRequests).toEqual([]);
      if (w === 320) expect((await box(input)).width).toBeGreaterThanOrEqual(120);
      await geometry(page, stop, send, clip, input, w); // one row
      stack.conversationPush(CONV, { kind: "status", state: "running" });
      await expect(stop).toBeEnabled();
      await expect(conv.getByTestId("status-interrupt")).toHaveCount(0);
      await stop.dblclick();
      await expect.poll(() => stack.interruptRequests).toEqual([CONV]);
      await page.waitForTimeout(200);
      expect(stack.interruptRequests).toEqual([CONV]);
      stack.conversationPush(CONV, { kind: "status", state: "idle" });
      await expect(stop).toBeDisabled();
    });

    test("two rows: left of send, >= 44px, the draft stays, nothing is sent", async ({ page, stack }) => {
      const { input, stop, send, clip } = await open(page, stack);
      stack.conversationPush(CONV, { kind: "status", state: "running" });
      await input.click();
      await input.fill("書きかけの文");
      await expect(page.getByTestId("composer-field").filter({ visible: true })).toHaveAttribute("data-expanded", "");
      await expect(stop).toBeEnabled();
      await geometry(page, stop, send, clip, input, w);
      if (OUT) await page.screenshot({ path: `${OUT}/two-rows-${w}.png` });
      await stop.click();
      await expect.poll(() => stack.interruptRequests).toEqual([CONV]);
      await expect(input).toHaveValue("書きかけの文");
      expect(stack.sendMessageRequests).toEqual([]);
    });

    test("idle with a background subagent running: enabled", async ({ page, stack }) => {
      const { stop } = await open(page, stack, { background: { subagents: 2, tasks: 0 } });
      stack.conversationPush(CONV, { kind: "status", state: "idle" });
      await expect(stop).toBeEnabled();
      await stop.click();
      await expect.poll(() => stack.interruptRequests).toEqual([CONV]);
    });
  });
}

test.describe("composer interrupt shots 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("shots", async ({ page, stack }) => {
    test.skip(!OUT);
    const { stop } = await open(page, stack);
    await page.screenshot({ path: `${OUT}/idle-390.png` });
    stack.conversationPush(CONV, { kind: "status", state: "running" });
    await expect(stop).toBeEnabled();
    await page.screenshot({ path: `${OUT}/working-390.png` });
  });
});

test.describe("composer interrupt iPad landscape 1180 (pointer: coarse)", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  test("in the composer, not in the band", async ({ page, stack }) => {
    const { conv, stop, send, clip, input } = await open(page, stack);
    await expect(stop).toBeDisabled();
    stack.conversationPush(CONV, { kind: "status", state: "running" });
    await expect(stop).toBeEnabled();
    await expect(conv.getByTestId("status-interrupt").filter({ visible: true })).toHaveCount(0);
    await geometry(page, stop, send, clip, input, 1180);
    if (OUT) await page.screenshot({ path: `${OUT}/ipad-landscape-working.png` });
  });
});

test.describe("composer interrupt in a temp chat", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.afterEach(({ stack }) => stack.setTempChat(false));
  test("temp's button reaches the temp chat only; main's reaches main only", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.setTempChat(true, null);
    stack.interruptRequests.length = 0;
    stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の最初の応答" } }];
    stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", activity: "working" }, { name: "alpha", state: "connected" }]);
    await page.goto(`/s/${CONV}`);
    const conv = page.getByTestId("conversation-session");
    const stop = conv.getByTestId("composer-interrupt").filter({ visible: true });
    await expect(stop).toBeEnabled();
    await conv.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await expect(stop).toBeDisabled(); // temp is idle although main works
    await stop.click({ force: true });
    expect(stack.interruptRequests).toEqual([]);
    stack.conversationPush(TEMP, { kind: "status", state: "running" });
    await expect(stop).toBeEnabled();
    await stop.click();
    await expect.poll(() => stack.interruptRequests).toEqual([TEMP]);
    await page.getByTestId("temp-back").click();
    await expect(stop).toBeEnabled();
    await stop.click();
    await expect.poll(() => stack.interruptRequests).toEqual([TEMP, CONV]);
  });
});
