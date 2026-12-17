// UI7: a `view: conversation` session opens as the conversation view (status bar + conversation + composer) on the web,
// at PC width and on the phone, as on the desktop (UI6); a terminal-view session shows the notice only. The fake center (stack.ts)
// answers conversationPage / pendingAsks / sendMessage / answerAsk and feeds the conversation subscription.
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { Stack } from "./stack";

export const CONV = "talk";

/** A `view: conversation` session with one exchange already held by the center (and, with `ask`, a waiting permission ask), beside a session. */
export function putConversationSession(stack: Stack, ask = false) {
  const at = Date.now();
  stack.conversations[CONV] = [
    { kind: "user_message", seq: 1, at, data: { text: "最初の発言", from: { kind: "desktop" }, queued: false } },
    { kind: "assistant_block", seq: 2, at, data: { messageId: "m1", index: 0, block: "text", text: "最初の応答" } },
  ];
  delete stack.conversationPendingAsks[CONV];
  delete stack.conversationPaged[CONV]; // the stack lives for the worker: a test that served pages does not change the next one
  if (ask) {
    const body = { askId: "ask-1", type: "permission", toolName: "Bash", input: { command: "ls" } };
    stack.conversations[CONV].push({ kind: "ask", seq: 3, at, data: body });
    stack.conversationPendingAsks[CONV] = [{ ...body, at }];
  }
  stack.sendMessageRequests.length = 0;
  stack.sendMessageAttachments.length = 0;
  stack.answerAskRequests.length = 0;
  stack.center.tools.set("session_list", [
    { name: CONV, state: "connected", view: "conversation" },
    { name: "alpha", state: "connected" },
  ]);
}

/** Sends from the composer the way its version does: the web version's button, or Enter in the desktop version (PC browsers). */
export async function submit(page: Page) {
  const send = page.getByTestId("composer-send");
  if ((await send.count()) > 0) await send.click();
  else await page.getByTestId("composer-input").press("Enter");
}
/**
 * The composer's button that opens the temporary chat. Narrower than 360px the one-row composer has no room for it: the input is
 * focused first (two rows), as the user does.
 */
export async function tempButton(page: Page) {
  const conv = page.getByTestId("conversation-session");
  if (page.viewportSize()!.width < 360) await conv.getByTestId("composer-input").filter({ visible: true }).click();
  return conv.getByTestId("composer-temp").filter({ visible: true });
}
export async function openTempChat(page: Page) {
  await (await tempButton(page)).click();
}
/** No horizontal scroll on the page (nothing wider than the window). */
export const noSideScroll = (page: Page) =>
  page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>('[data-testid="conversation-scroller"]');
    return document.documentElement.scrollWidth <= window.innerWidth && (!sc || sc.scrollWidth <= sc.clientWidth);
  });

/** The tests, with `open` showing a session (PC: the URL picks it on the main screen; phone: its own page). */
export function conversationTests(open: (page: Page, name: string) => Promise<void>) {
  test("a conversation session opens as the conversation view; a sent message and the streamed reply are drawn", async ({ page, stack }) => {
    putConversationSession(stack);
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    await expect(conv).toBeVisible();
    await expect(conv.getByTestId("status-bar")).toBeVisible();
    await expect(conv.getByTestId("composer")).toBeVisible();
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
    await expect.poll(() => stack.conversationStreams(CONV)).toBeGreaterThan(0);

    await conv.getByTestId("composer-input").fill("こんにちは");
    await submit(page);
    await expect.poll(() => stack.sendMessageRequests).toEqual([{ session: CONV, text: "こんにちは" }]);
    await expect(conv.getByText("こんにちは")).toBeVisible();
    stack.conversationPush(CONV, { kind: "assistant_block", messageId: "m2", index: 0, block: "text", text: "応答が届いた" });
    await expect(conv.getByTestId("message-assistant").filter({ hasText: "応答が届いた" })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
  });

  test("answering a permission ask sends answerAsk", async ({ page, stack }) => {
    putConversationSession(stack, true);
    await open(page, CONV);
    const ask = page.getByTestId("conversation-session").getByTestId("ask-permission");
    await expect(ask).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await ask.getByTestId("ask-allow").click();
    await expect
      .poll(() => stack.answerAskRequests.map((r) => ({ session: r.session, askId: r.askId, decision: (r.reply as { decision: string }).decision })))
      .toEqual([{ session: CONV, askId: "ask-1", decision: "allow" }]);
  });

  test("a terminal-view session shows the notice, not a conversation", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation" }, { name: "alpha", state: "connected", view: "terminal" }]);
    await open(page, "alpha");
    await expect(page.getByTestId("terminal-view-notice")).toBeVisible();
    await expect(page.getByTestId("conversation-session")).toHaveCount(0);
    expect(await noSideScroll(page)).toBe(true);
  });

  // M1: a session stopped at a start-up gate (starting + needs-input) answers it in the conversation (AskCard), not in a terminal.
  test("a starting session waiting at a gate shows the ask and answers it", async ({ page, stack }) => {
    putConversationSession(stack, true);
    stack.center.tools.set("session_list", [{ name: CONV, state: "starting", activity: "needs-input", view: "conversation" }, { name: "alpha", state: "connected" }]);
    await open(page, CONV);
    const ask = page.getByTestId("conversation-session").getByTestId("ask-permission");
    await expect(ask).toBeVisible();
    await ask.getByTestId("ask-allow").click();
    await expect.poll(() => stack.answerAskRequests.length).toBe(1);
  });

  // M2: the notice does not leave the session without settings / sleep.
  test("a terminal-view session keeps the settings and sleep entrances under the notice", async ({ page, stack }) => {
    putConversationSession(stack);
    stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation" }, { name: "alpha", state: "connected", view: "terminal" }]);
    await open(page, "alpha");
    await expect(page.getByTestId("terminal-view-notice")).toBeVisible();
    await expect(page.getByTestId("terminal-view-sleep")).toBeVisible();
    await page.getByTestId("terminal-view-settings").click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  // L3: room between the conversation and the composer's input, and below the last message.
  test("spacing: the conversation, its last message and the composer's input do not crowd each other", async ({ page, stack }) => {
    putConversationSession(stack);
    for (let i = 0; i < 30; i++) stack.conversations[CONV]!.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `s${i}`, index: 0, block: "text", text: `行 ${i}` } });
    await open(page, CONV);
    const conv = page.getByTestId("conversation-session");
    const wide = page.viewportSize()!.width >= 1024;
    const last = conv.getByTestId("message-assistant").filter({ hasText: "行 29" });
    await expect(last).toBeVisible();
    const scroller = conv.getByTestId("conversation-scroller");
    const input = conv.getByTestId("composer-input");
    const gaps = async () => {
      const s = (await scroller.boundingBox())!;
      const i = (await input.boundingBox())!;
      const l = (await last.boundingBox())!;
      const c = (await conv.getByTestId("composer").boundingBox())!;
      return { inputGap: i.y - (s.y + s.height), lastGap: s.y + s.height - (l.y + l.height), left: i.x - s.x, bottom: c.y + c.height - (i.y + i.height) };
    };
    const g = await gaps();
    expect(g.inputGap).toBeGreaterThanOrEqual(wide ? 16 : 12);
    // the last message's own row padding (6px) counts in the gap: 24 / 16 px of end padding + the row's
    expect(g.lastGap).toBeGreaterThanOrEqual(wide ? 24 : 16);
    expect(g.left).toBeGreaterThanOrEqual(16);
    expect(g.bottom).toBeGreaterThanOrEqual(12);
    if (process.env.L3_SHOTS) await page.screenshot({ path: `${process.env.L3_SHOTS}/spacing-${process.env.L3_PHASE ?? "after"}-${page.viewportSize()!.width}.png` });

    // the composer grows to 5 lines: the last message stays above it and at the bottom
    await input.fill(["1", "2", "3", "4", "5"].join("\n"));
    await expect.poll(async () => {
      const s = (await scroller.boundingBox())!;
      const l = (await last.boundingBox())!;
      return l.y + l.height <= s.y + s.height - (wide ? 24 : 16) + 1 && l.y >= s.y;
    }).toBe(true);
    expect((await gaps()).inputGap).toBeGreaterThanOrEqual(wide ? 16 : 12);
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  });

  // L1: the conversation area is black whatever the app's colour scheme; consecutive tool calls fold into one line.
  for (const scheme of ["dark", "light"] as const) {
    test(`tool calls fold into one line and the area is black (${scheme} setting)`, async ({ page, stack }) => {
      await page.emulateMedia({ colorScheme: scheme });
      putConversationSession(stack, true);
      const at = Date.now();
      const evs = stack.conversations[CONV]!;
      evs.push(
        { kind: "tool_call", seq: 10, at, data: { toolUseId: "t1", name: "Bash", input: { command: "ls", description: "一覧を見る" } } },
        { kind: "tool_result", seq: 11, at, data: { toolUseId: "t1", content: "a\nb", isError: false } },
        { kind: "tool_call", seq: 12, at, data: { toolUseId: "t2", name: "Read", input: { file_path: "/x/y.ts" } } },
        { kind: "tool_result", seq: 13, at, data: { toolUseId: "t2", content: "boom", isError: true } },
        { kind: "tool_call", seq: 14, at, data: { toolUseId: "t3", name: "Bash", input: { command: "sleep 9" } } },
      );
      await open(page, CONV);
      const conv = page.getByTestId("conversation-session");
      const run = conv.getByTestId("tool-run");
      await expect(run).toHaveCount(1);
      const line = run.getByTestId("tool-run-line");
      await expect(line).toHaveAttribute("aria-expanded", "false");
      await expect(run.getByTestId("tool-run-summary")).toHaveText("コマンド 2 回、読み取り 1 件");
      await expect(run.getByTestId("tool-run-failed")).toHaveText("失敗 1");
      await expect(run.getByTestId("tool-run-now")).toContainText("sleep 9");
      await expect(conv.getByTestId("ask-permission")).toBeVisible();
      expect(await noSideScroll(page)).toBe(true);
      // fold line, closed and finished: the summary + "失敗 N" stay inside the window
      const m = await conv.getByTestId("conversation-scroller").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      console.log(`I3 measure width=${page.viewportSize()!.width} scrollWidth=${m.sw} clientWidth=${m.cw} summary=${(await run.getByTestId("tool-run-summary").boundingBox())?.width}`);
      // black background, same as the 0.1.101 terminal (#020617)
      for (const t of ["conversation-session", "conversation-scroller", "composer"]) {
        const bg = await (t === "conversation-session" ? conv : conv.getByTestId(t)).evaluate((el) => {
          let e: Element | null = el;
          while (e && getComputedStyle(e).backgroundColor === "rgba(0, 0, 0, 0)") e = e.parentElement;
          return e ? getComputedStyle(e).backgroundColor : "";
        });
        expect(bg).toBe("rgb(2, 6, 23)");
      }
      // open: one line per call; a count grows without a new row
      await line.focus();
      await page.keyboard.press("Enter");
      await expect(line).toHaveAttribute("aria-expanded", "true");
      await expect(run.getByTestId("tool-call")).toHaveCount(3);
      await run.getByTestId("tool-call-line").first().click();
      await expect(run.getByTestId("tool-call-input")).toBeVisible();
      if (process.env.L1_SHOTS) await page.screenshot({ path: `${process.env.L1_SHOTS}/after-open-${scheme}-${page.viewportSize()!.width}.png` });
      stack.conversationPush(CONV, { kind: "tool_call", toolUseId: "t4", name: "Read", input: { file_path: "/z.ts" } });
      await expect(run.getByTestId("tool-run-summary")).toHaveText("コマンド 2 回、読み取り 2 件");
      await expect(conv.getByTestId("tool-run")).toHaveCount(1);
      await expect(line).toHaveAttribute("aria-expanded", "true"); // stays open on a new event
      await line.click();
      await expect(line).toHaveAttribute("aria-expanded", "false");
      if (process.env.L1_SHOTS) await page.screenshot({ path: `${process.env.L1_SHOTS}/after-closed-${scheme}-${page.viewportSize()!.width}.png` });
    });
  }

  // L2: a pasted image is saved and put on the composer as an attachment; an attachment alone can be sent.
  test("a pasted image becomes an attachment", async ({ page, stack }) => {
    putConversationSession(stack);
    await page.route(`**/api/sessions/${CONV}/attachments`, (r) =>
      r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ saved: ["/saved/p.png"], errors: [], attached: [{ id: "p.png", name: "image", type: "image/png" }] }) }),
    );
    await open(page, CONV);
    const input = page.getByTestId("conversation-session").getByTestId("composer-input");
    await expect(input).toBeVisible();
    await input.evaluate((el) => {
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([png], "x.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    if ((await page.getByTestId("composer-send").count()) > 0) await expect(page.getByTestId("composer-send")).toBeEnabled();
  });
}

/**
 * 利用者の「上へ読む」操作。WebKit の mobile では `mouse.wheel` が使えないので、WheelEvent を送ってから scrollTop を動かす
 * （ConversationView は @wheel.passive で利用者の操作と数える）。両 engine で使う。
 */
export async function userScroll(scroller: import("@playwright/test").Locator, dy: number): Promise<void> {
  await scroller.evaluate((el, d) => {
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: d, bubbles: true, cancelable: true }));
    el.scrollTop = Math.max(0, el.scrollTop + d);
  }, dy);
}
