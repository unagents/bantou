// H8: iPad landscape (width >= 1024px, pointer: coarse): the buttons pressed with a finger are 44px or more (a row, 40px), do not
// overlap and stay inside the window. A mouse PC (pointer: fine) keeps its sizes: they are written to $H8_OUT (JSON) to compare with an earlier commit.
import { appendFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { Stack } from "./stack";
import { CONV, putConversationSession } from "./conversation-session.shared";

const OUT = process.env.H8_OUT ?? "";
const TEMP = `${CONV}#temp`;
const IDS = [
  "status-interrupt", "ask-allow", "ask-deny", "ask-always", "ask-deny-send", "ask-option", "ask-answer", "ask-plan-approve", "ask-plan-reject",
  "temp-back", "temp-reopen", "conversation-unseen", "composer-attachment-remove", "open-add-session", "open-center-update", "open-approvals",
  "open-settings", "open-center", "session-remote-open", "session-bar-stop", "session-bar-wake", "tab-server", "session-settings-open", "session-sleep", "side-row", "session-activity-summary-working",
  "session-activity-summary-needs-input", "session-activity-summary-idle", "composer-attach", "composer-temp", "composer-send", "composer-interrupt",
];
const ROWS = new Set(["side-row", "session-settings-open", "session-sleep"]);

type R = { id: string; x: number; y: number; w: number; h: number };
async function rects(page: Page): Promise<R[]> {
  return page.evaluate((ids) => {
    const out: { id: string; x: number; y: number; w: number; h: number }[] = [];
    for (const id of ids)
      document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`).forEach((el, i) => {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0 && el.getClientRects().length > 0) out.push({ id: `${id}#${i}`, x: b.x, y: b.y, w: b.width, h: b.height });
      });
    return out;
  }, IDS);
}
const base = (id: string) => id.split("#")[0]!;

async function check(page: Page, tag: string, touch: boolean) {
  if (process.env.H8_SHOT) await page.screenshot({ path: `${process.env.H8_SHOT}/${page.viewportSize()!.width}-${touch ? "touch" : "mouse"}-${tag}.png` });
  const rs = await rects(page);
  expect(rs.length).toBeGreaterThan(3);
  if (OUT) appendFileSync(OUT, JSON.stringify({ tag, rs: rs.map((r) => `${r.id} ${Math.round(r.w)}x${Math.round(r.h)}`) }) + "\n");
  if (!touch) return;
  const vp = page.viewportSize()!;
  for (const r of rs) {
    const min = ROWS.has(base(r.id)) ? 40 : 44;
    // the side row's height is the list's row; its width is whatever remains
    expect(r.h, `${tag} ${r.id} height`).toBeGreaterThanOrEqual(min - 0.5);
    if (base(r.id) !== "side-row") expect(r.w, `${tag} ${r.id} width`).toBeGreaterThanOrEqual(min - 0.5);
    expect(r.x, `${tag} ${r.id} left`).toBeGreaterThanOrEqual(-0.5);
    expect(r.x + r.w, `${tag} ${r.id} right`).toBeLessThanOrEqual(vp.width + 0.5);
    expect(r.y + r.h, `${tag} ${r.id} bottom`).toBeLessThanOrEqual(vp.height + 0.5);
  }
  for (let i = 0; i < rs.length; i++)
    for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i]!, b = rs[j]!;
      const ov = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
      expect(ov, `${tag} overlap ${a.id} / ${b.id}`).toBe(false);
    }
}

const askBody = (askId: string, type: string, toolName: string, input: unknown) => ({ askId, type, toolName, input });
function putAsk(stack: Stack, key: string, body: ReturnType<typeof askBody>) {
  const at = Date.now();
  stack.conversations[key] ??= [];
  stack.conversations[key]!.push({ kind: "ask", seq: 10, at, data: body });
  stack.conversationPendingAsks[key] = [{ ...body, at }];
}
const working = (stack: Stack) =>
  stack.center.tools.set("session_list", [
    { name: CONV, state: "connected", view: "conversation", activity: "working" },
    { name: "alpha", state: "connected", activity: "needs-input" },
    { name: "beta", state: "connected", activity: "idle" },
  ]);

function scenarios(touch: boolean) {
  test("main: permission card + working", async ({ page, stack }) => {
    putConversationSession(stack, true);
    working(stack);
    await page.goto(`/s/${CONV}`);
    await expect(page.getByTestId("ask-allow")).toBeVisible();
    await check(page, "main-permission", touch);
  });
  test("main: working (interrupt)", async ({ page, stack }) => {
    putConversationSession(stack);
    working(stack);
    await page.goto(`/s/${CONV}`);
    await expect(page.locator(`[data-testid="status-interrupt"], [data-testid="composer-interrupt"]:not([aria-disabled="true"])`).filter({ visible: true })).toBeVisible();
    await check(page, "main-working", touch);
  });
  test("main: question + plan", async ({ page, stack }) => {
    putConversationSession(stack);
    working(stack);
    putAsk(stack, CONV, askBody("q1", "question", "AskUserQuestion", { questions: [{ question: "どれ？", header: "選択", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }, { label: "C", description: "c" }] }] }));
    await page.goto(`/s/${CONV}`);
    await expect(page.getByTestId("ask-option").first()).toBeVisible();
    await check(page, "main-question", touch);
    stack.conversations[CONV]!.length = 2;
    putAsk(stack, CONV, askBody("p1", "plan", "ExitPlanMode", { plan: "計画" }));
    await page.reload();
    await expect(page.getByTestId("ask-plan-approve")).toBeVisible();
    await check(page, "main-plan", touch);
  });
  test("temp chat: card + band", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.setTempChat(true);
    stack.conversations[TEMP] = [{ kind: "assistant_block", seq: 1, at: Date.now(), data: { messageId: "t1", index: 0, block: "text", text: "一時の最初の応答" } }];
    putAsk(stack, TEMP, askBody("t-r", "permission", "Bash", { command: "ls" }));
    await page.goto(`/s/${CONV}`);
    await page.getByTestId("composer-temp").click();
    await expect(page.getByTestId("temp-back")).toBeVisible();
    await expect(page.getByTestId("ask-allow").filter({ visible: true })).toBeVisible();
    await check(page, "temp-permission", touch);
    stack.tempGone(CONV);
    await expect(page.getByTestId("temp-reopen")).toBeVisible();
    await check(page, "temp-closed", touch);
    stack.setTempChat(false);
  });
}

for (const { w, h } of [{ w: 1180, h: 820 }, { w: 1024, h: 768 }])
  test.describe(`touch ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true });
    scenarios(true);
  });
for (const { w, h } of [{ w: 1440, h: 900 }, { w: 1024, h: 768 }])
  test.describe(`mouse ${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h } });
    scenarios(false);
  });
