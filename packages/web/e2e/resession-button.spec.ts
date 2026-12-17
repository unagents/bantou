// U-0110: the composer's 「リセッション」 button (asks first, then sends the fixed instruction once as a user message).
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";
import { drawn, resetVisual, setVisual } from "./viewport-fit.shared";
import { RESESSION_TEXT } from "../../ui/composables/conversationInput";
import type { Page } from "@playwright/test";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const OUT = process.env.RESESSION_SHOTS;
const btn = (page: Page) => page.getByTestId("composer-resession").filter({ visible: true });
const input = (page: Page) => page.getByTestId("composer-input").filter({ visible: true });

async function open(page: Page, stack: import("./stack").Stack, working = false) {
  putConversationSession(stack);
  stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", ...(working ? { activity: "working" } : {}) }, { name: "alpha", state: "connected" }]);
  stack.tempCalls.length = 0;
  await page.addInitScript(() => { HTMLInputElement.prototype.click = function () {}; });
  await page.route("**/api/sessions/*/attachments", (r) => r.fulfill({ json: { saved: ["/saved/p.png"], errors: [], attached: [{ id: "p.png", name: "p.png" }] } }));
  await page.goto(`/s/${CONV}`);
  await expect(input(page)).toBeVisible();
}

test.describe("390 phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("one row hides it; two rows show a 44px button; ask first, cancel sends nothing, confirm sends once and keeps draft + attachment", async ({ page, stack }) => {
    await open(page, stack);
    await expect(btn(page)).toHaveCount(0);
    await input(page).fill("打ちかけ");
    await page.getByTestId("composer-attach").click();
    await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
    await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    await expect(btn(page)).toBeVisible();
    const b = (await btn(page).boundingBox())!;
    expect(Math.round(b.width)).toBe(44);
    expect(Math.round(b.height)).toBe(44);
    await expect(btn(page)).toHaveAttribute("aria-label", "リセッション");
    await expect(btn(page)).toHaveAttribute("title", "リセッション");
    const field = (await page.getByTestId("composer-field").filter({ visible: true }).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(field.x);
    expect(b.x + b.width).toBeLessThanOrEqual(field.x + field.width + 0.5);
    if (OUT) await page.screenshot({ path: `${OUT}/390-two-rows.png` });
    await btn(page).click();
    await expect(page.getByTestId("resession-confirm")).toBeVisible();
    await expect(page.getByText("リセッションする。途中の作業は引き継ぎ、終わりしだい再起動する。")).toBeVisible();
    expect(stack.sendMessageRequests).toEqual([]);
    if (OUT) await page.screenshot({ path: `${OUT}/390-confirm.png` });
    await page.getByTestId("resession-cancel").click();
    await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
    expect(stack.sendMessageRequests).toEqual([]);
    await btn(page).click();
    await page.getByTestId("resession-confirm").dblclick();
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: RESESSION_TEXT }]);
    await drawn(page);
    expect(stack.sendMessageRequests.length).toBe(1);
    await expect(input(page)).toHaveValue("打ちかけ");
    await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
  });

  test("the confirm stays inside the visible area while the keyboard is in", async ({ page, stack }) => {
    await open(page, stack);
    await input(page).fill("x");
    await input(page).focus();
    const kb = 380;
    await setVisual(page, 844 - kb);
    await btn(page).click();
    const c = page.getByTestId("resession-confirm");
    await expect(c).toBeVisible();
    const r = (await c.boundingBox())!;
    expect(r.y + r.height).toBeLessThanOrEqual(844 - kb + 1);
    expect(r.y).toBeGreaterThanOrEqual(0);
    await resetVisual(page);
  });

  test("not on the temporary chat", async ({ page, stack }) => {
    await open(page, stack);
    stack.setTempChat(true);
    await page.goto(`/s/${CONV}`);
    await input(page).fill("x");
    await expect(btn(page)).toBeVisible();
    await page.getByTestId("composer-temp").filter({ visible: true }).click();
    await expect(page.getByTestId("temp-band")).toBeVisible();
    await input(page).fill("y");
    await expect(btn(page)).toHaveCount(0);
    stack.setTempChat(false);
  });

  test.skip("disabled when the input is locked: no ask", async ({ page, stack }) => {
    await open(page, stack);
    stack.setSessions([CONV, "alpha"], [CONV]);
    await page.goto(`/s/${CONV}`);
    await input(page).fill("x");
    await expect(btn(page)).toHaveAttribute("aria-disabled", "true");
    await btn(page).click();
    await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
    expect(stack.sendMessageRequests).toEqual([]);
  });

  test("works while working", async ({ page, stack }) => {
    await open(page, stack, true);
    await input(page).fill("x");
    await btn(page).click();
    await page.getByTestId("resession-confirm").click();
    await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
  });
});

test.describe("820 locked", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });
  test("disabled when the input is locked: no ask", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.setSessions([CONV, "alpha"], [CONV]);
    await page.goto(`/s/${CONV}`);
    await expect(btn(page)).toBeVisible();
    await expect(btn(page)).toHaveAttribute("aria-disabled", "true");
    await btn(page).click({ force: true });
    await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
    expect(stack.sendMessageRequests).toEqual([]);
  });
});

test.describe("320 phone", () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  test("hidden in one row; two rows show it inside the field without overlap", async ({ page, stack }) => {
    await open(page, stack);
    await expect(btn(page)).toHaveCount(0);
    await input(page).fill("x");
    await expect(btn(page)).toBeVisible();
    const field = (await page.getByTestId("composer-field").filter({ visible: true }).boundingBox())!;
    const ids = ["composer-attach", "composer-resession", "composer-interrupt", "composer-send"];
    const boxes = [];
    for (const id of ids) boxes.push((await page.getByTestId(id).filter({ visible: true }).boundingBox())!);
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(field.x);
      expect(b.x + b.width).toBeLessThanOrEqual(field.x + field.width + 0.5);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(boxes[i]!.x + boxes[i]!.width <= boxes[j]!.x + 0.5 || boxes[j]!.x + boxes[j]!.width <= boxes[i]!.x + 0.5).toBe(true);
    if (OUT) await page.screenshot({ path: `${OUT}/320-two-rows.png` });
  });
});

// The usual way on a phone: tap the empty input, then the button. The confirm takes the focus, which must not fold the composer and close it.
for (const [w, h] of [[390, 844], [320, 568]] as const) {
  test.describe(`${w} empty input`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    const field = (page: Page) => page.getByTestId("composer-field").filter({ visible: true });
    const confirm = (page: Page) => page.getByTestId("resession-confirm");

    /** Tap the empty input (keyboard in), then the button; the confirm stays and the composer keeps its place. */
    async function ask(page: Page) {
      await input(page).tap();
      await setVisual(page, h - Math.round(h * 0.45));
      await expect(btn(page)).toBeVisible();
      await drawn(page);
      const before = (await field(page).boundingBox())!;
      await btn(page).tap();
      await expect(confirm(page)).toBeVisible();
      await page.waitForTimeout(600);
      await expect(confirm(page)).toBeVisible();
      await expect(btn(page)).toHaveCount(1);
      expect((await field(page).boundingBox())!.height).toBeCloseTo(before.height, 0);
      expect((await field(page).boundingBox())!.y).toBeCloseTo(before.y, 0);
      // the keyboard goes out because the confirm has the focus
      await resetVisual(page);
      await page.waitForTimeout(300);
      await expect(confirm(page)).toBeVisible();
      expect((await field(page).boundingBox())!.height).toBeCloseTo(before.height, 0);
    }
    /** Back to one row: the button is hidden and the input does not take the focus back. */
    async function oneRow(page: Page) {
      await expect(confirm(page)).toHaveCount(0);
      await expect(btn(page)).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(btn(page)).toHaveCount(0);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null)).not.toBe("composer-input");
    }

    test("the confirm stays and sends once, then the composer is back to one row", async ({ page, stack }) => {
      await open(page, stack);
      await ask(page);
      await confirm(page).tap();
      await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: RESESSION_TEXT }]);
      await oneRow(page);
      expect(stack.sendMessageRequests.length).toBe(1);
    });

    test("cancel, Esc and a click outside close it, send nothing, and the composer is back to one row each time", async ({ page, stack }) => {
      await open(page, stack);
      await ask(page);
      await page.getByTestId("resession-cancel").tap();
      await oneRow(page);
      await ask(page);
      await page.keyboard.press("Escape");
      await oneRow(page);
      await ask(page);
      await page.mouse.click(w / 2, 12); // not a touch tap: WebKit sends no click for a tap on the plain overlay (the same for any modal)
      await oneRow(page);
      expect(stack.sendMessageRequests).toEqual([]);
    });
  });
}

for (const [w, h, touch, shot] of [[820, 1180, true, ""], [1180, 820, true, "ipad-landscape"], [1440, 900, false, "pc-1440"]] as const) {
  test.describe(`${w}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch });
    test("shown in one row, 44px, inside the field", async ({ page, stack }) => {
      await open(page, stack);
      await expect(btn(page)).toBeVisible();
      const b = (await btn(page).boundingBox())!;
      expect(Math.round(b.width)).toBe(44);
      expect(Math.round(b.height)).toBe(44);
      const field = (await page.getByTestId("composer-field").filter({ visible: true }).boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(field.x + field.width + 0.5);
      if (OUT && shot) await page.screenshot({ path: `${OUT}/${shot}.png` });
      await btn(page).click();
      await page.getByTestId("resession-confirm").click();
      await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: RESESSION_TEXT }]);
    });
  });
}

test.describe("1440 review fixes (K-0110)", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

  test("switching the session with the confirm open closes it and sends to neither", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.conversations["talk2"] = [];
    stack.center.tools.set("session_list", [
      { name: CONV, state: "connected", view: "conversation" },
      { name: "talk2", state: "connected", view: "conversation" },
    ]);
    await page.goto(`/s/${CONV}`);
    await expect(btn(page)).toBeVisible();
    await btn(page).click();
    await expect(page.getByTestId("resession-confirm")).toBeVisible();
    await page.evaluate(() => (document.querySelector("#__nuxt") as any).__vue_app__.config.globalProperties.$router.push("/s/talk2"));
    await expect(page).toHaveURL(/\/s\/talk2/);
    await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
    await expect(btn(page)).toBeVisible();
    expect(stack.sendMessageRequests).toEqual([]);
  });

  for (const [label, patch, title] of [
    ["stopped", { state: "stopped" }, "動いていない"],
    ["starting", { state: "starting" }, "起動中"],
  ] as const) {
    test(`disabled while ${label}: titled, no ask`, async ({ page, stack }) => {
      putConversationSession(stack);
      stack.center.tools.set("session_list", [{ name: CONV, view: "conversation", ...({ state: "connected", ...patch }) }, { name: "alpha", state: "connected" }]);
      await page.goto(`/s/${CONV}`);
      await expect(btn(page)).toBeVisible();
      await expect(btn(page)).toHaveAttribute("aria-disabled", "true");
      await expect(btn(page)).toHaveAttribute("title", new RegExp(title));
      await btn(page).click({ force: true });
      await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
      expect(stack.sendMessageRequests).toEqual([]);
    });
  }
});
