// 送った直後（入力欄は空でフォーカスが残る）に、会話の中の物を 1 回 tap / click して効く（blur で枠が縮んで click が外れない）。
// 指では pointerup の後に blur が来る。会話は窓より長く（枠の高さの変化で会話がずれる形）、末尾を見ている時と途中を見ている時の 2 つ。
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { Stack } from "./stack";
import { CONV, putConversationSession, userScroll } from "./conversation-session.shared";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
const ATT = [{ id: "20261215-010101-01.png", name: "image", mimeType: "image/png" }];

const filler = (stack: Stack, n: number, tag: string) => {
  for (let i = 0; i < n; i++) stack.conversationPush(CONV, { kind: "user_message", text: `${tag}${i}: ${"長い行 ".repeat(8)}`, from: { kind: "web", id: "w" }, queued: false });
};

async function setup(page: Page, stack: Stack, mode: "tail" | "mid") {
  putConversationSession(stack);
  await page.route(`**/api/sessions/${CONV}/attachments/*`, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.goto(`/s/${CONV}`);
  const conv = page.getByTestId("conversation-session");
  filler(stack, 14, "f");
  stack.conversationPush(CONV, { kind: "user_message", text: "写真つき", attachments: ATT, from: { kind: "web", id: "w" }, queued: false });
  stack.conversationPush(CONV, { kind: "notice", level: "info", code: "system:a_new", text: "a_new: x" });
  for (const n of ["b_new", "c_new", "d_new", "e_new"]) stack.conversationPush(CONV, { kind: "notice", level: "info", code: `system:${n}`, text: `${n}: y` });
  stack.conversationPush(CONV, { kind: "tool_call", toolUseId: "tx1", name: "Bash", input: { command: "ls", description: "一覧" } });
  stack.conversationPush(CONV, { kind: "tool_result", toolUseId: "tx1", content: "a", isError: false });
  if (mode === "mid") filler(stack, 14, "g");
  const photo = conv.getByTestId("message-user-image").first();
  const tool = conv.getByTestId("tool-run-line").first();
  const group = conv.getByTestId("notice-group-line").first();
  const scroller = conv.getByTestId("conversation-scroller");
  const input = page.getByTestId("composer-input");
  const field = page.getByTestId("composer-field");
  // 窓より長い事
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight * 2)).toBe(true);
  const show = async (loc: typeof photo) => {
    if (mode === "tail") await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    else {
      // 利用者の wheel で上へ（付いて行く状態を外し、仮想 scroll の行を出す）
      for (let i = 0; i < 40 && (i === 0 || (await loc.count()) === 0); i++) { await userScroll(scroller, -250); await page.waitForTimeout(60); }
    }
    await expect(loc).toBeVisible();
    await expect.poll(async () => { if (mode === "mid") await loc.evaluate((el) => el.scrollIntoView({ block: "center" })); const b = await loc.boundingBox(); const s = (await scroller.boundingBox())!; return !!b && b.y >= s.y && b.y + b.height <= s.y + s.height; }).toBe(true);
  };
  const send = async (how: "tap" | "click") => {
    await input[how]();
    await input.fill("x");
    await page.getByTestId("composer-send")[how]();
    await expect(input).toHaveValue("");
    // 送るとフォーカスが外れ、空の欄は 1 段に戻る
    await expect(input).not.toBeFocused();
    await expect(field).not.toHaveAttribute("data-expanded", "");
  };
  // 空の欄にフォーカスだけを置いた形（2 段のまま）
  const focusOnly = async (how: "tap" | "click") => {
    await input[how]();
    await expect(input).toBeFocused();
    await expect(field).toHaveAttribute("data-expanded", "");
  };
  return { conv, photo, tool, group, scroller, input, field, big: page.getByTestId("message-user-image-big"), show, send, focusOnly };
}

for (const vp of [{ width: 390, height: 844 }, { width: 1180, height: 820 }]) {
  for (const mode of ["tail", "mid"] as const) {
    for (const how of ["tap", "click"] as const) {
      test.describe(`${how} after send ${mode} ${vp.width}x${vp.height}`, () => {
        test.use({ viewport: vp, hasTouch: true, isMobile: true });
        test(`one ${how} on a photo (middle, top, bottom edge), a tool line and the notice row works after the send blurred and shrank the composer`, async ({ page, stack }) => {
          const t = await setup(page, stack, mode);
          await t.show(t.photo);
          const h = (await t.photo.boundingBox())!.height;
          for (const position of [undefined, { x: 8, y: 8 }, { x: 8, y: h - 6 }]) {
            await t.show(t.photo);
            await (position ? t.focusOnly(how) : t.send(how));
            await t.photo[how]({ position });
            await expect(t.big).toBeVisible();
            await t.big[how]();
            await expect(t.big).toHaveCount(0);
          }
          await t.show(t.tool);
          await t.send(how);
          const open0 = await t.tool.getAttribute("aria-expanded");
          await t.tool[how]();
          await expect(t.tool).not.toHaveAttribute("aria-expanded", open0 ?? "");
          await t.show(t.group);
          await t.send(how);
          const g0 = await t.group.getAttribute("aria-expanded");
          await t.group[how]();
          await expect(t.group).not.toHaveAttribute("aria-expanded", g0 ?? "");
        });
      });
    }
    test.describe(`shrink keeps the view ${mode} ${vp.width}x${vp.height}`, () => {
      test.use({ viewport: vp, hasTouch: true, isMobile: true });
      test("after the composer shrinks the tail stays visible / the viewed row does not move; closed photo returns to the same place", async ({ page, stack }) => {
        const t = await setup(page, stack, mode);
        await t.show(t.tool);
        await t.send("tap");
        const y0 = (await t.tool.boundingBox())!.y;
        const gap0 = await t.scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
        await t.input.evaluate((el) => (el as HTMLElement).blur()); // pointer に依らない blur は、すぐ縮む
        await expect(t.field).not.toHaveAttribute("data-expanded", "");
        if (mode === "mid") await expect.poll(async () => Math.abs((await t.tool.boundingBox())!.y - y0)).toBeLessThanOrEqual(2);
        if (mode === "tail") await expect.poll(async () => await t.scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(2);
        // 写真を開いて閉じた後も、会話の位置は同じ
        await t.show(t.photo);
        const p0 = (await t.photo.boundingBox())!.y;
        await t.photo.tap();
        await expect(t.big).toBeVisible();
        await t.big.tap();
        await expect(t.big).toHaveCount(0);
        await expect.poll(async () => Math.abs((await t.photo.boundingBox())!.y - p0)).toBeLessThanOrEqual(2);
      });
      test("a pointer that began in the conversation holds the size until cancel (long press / scroll); a blur without a pointer shrinks at once", async ({ page, stack }) => {
        const t = await setup(page, stack, mode);
        await t.show(t.tool);
        await t.send("tap");
        await t.input.focus(); // 送信の後は blur 済み。空の欄にフォーカスを置き直す
        await t.tool.evaluate((el) => el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 7 })));
        await t.input.evaluate((el) => (el as HTMLElement).blur());
        await page.waitForTimeout(50);
        await expect(t.field).toHaveAttribute("data-expanded", "");
        await t.tool.evaluate((el) => el.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch", pointerId: 7 })));
        await expect(t.field).not.toHaveAttribute("data-expanded", "");
        // pointerup の後に click が来ない（400ms）時も縮む
        await t.send("tap");
        await t.input.focus(); // 送信の後は blur 済み。空の欄にフォーカスを置き直す
        await t.tool.evaluate((el) => el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 8 })));
        await t.tool.evaluate((el) => el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 8 })));
        await t.input.evaluate((el) => (el as HTMLElement).blur());
        await expect(t.field).toHaveAttribute("data-expanded", "");
        await expect(t.field).not.toHaveAttribute("data-expanded", "", { timeout: 2000 });
      });
    });
  }
}
