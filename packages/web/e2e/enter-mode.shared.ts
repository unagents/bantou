import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

export async function openEnter(page: Page, stack: Parameters<typeof putConversationSession>[0]) {
  putConversationSession(stack);
  await page.goto(`/s/${CONV}`);
  const conv = page.getByTestId("conversation-session");
  await expect(conv.getByTestId("composer-input")).toBeVisible();
  return { conv, input: conv.getByTestId("composer-input"), toggle: conv.getByTestId("composer-enter-mode"), field: conv.getByTestId("composer-field") };
}

/** 重なり 0・切れ 0（釦・文字の欄・送信が互いに重ならず、画面の中に在る） */
export async function expectNoOverlap(page: Page, ids: string[]) {
  const vp = page.viewportSize()!;
  const boxes: { id: string; x: number; y: number; w: number; h: number }[] = [];
  for (const id of ids) {
    const l = page.getByTestId("conversation-session").getByTestId(id);
    if ((await l.count()) === 0) continue;
    const b = (await l.boundingBox())!;
    expect(b.x, id).toBeGreaterThanOrEqual(-0.5);
    expect(b.y, id).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width, id).toBeLessThanOrEqual(vp.width + 0.5);
    expect(b.y + b.height, id).toBeLessThanOrEqual(vp.height + 0.5);
    boxes.push({ id, x: b.x, y: b.y, w: b.width, h: b.height });
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!, b = boxes[j]!;
      const ov = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      expect(ov, `${a.id} overlaps ${b.id}`).toBe(false);
    }
}
