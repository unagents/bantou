// UI6: a `view: conversation` session opens as the conversation view (status bar + conversation + composer); a terminal session
// stays a terminal. The fake center answers conversationPage / pendingAsks / sendMessage / answerAsk and feeds the conversation subscription.
import type { Page } from "@playwright/test";

import { expect, pickSession, sessionMain, test } from "./fixtures";
import { boardSeed } from "./seed";
import { RESESSION_TEXT } from "../../ui/composables/conversationInput";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  conversations: Record<string, { kind: string; seq: number; at: number; data: Record<string, unknown> }[]>;
  conversationPendingAsks: Record<string, Record<string, unknown>[]>;
  conversationPush: (session: string, body: Record<string, unknown>) => void;
  conversationPartial: (session: string, data: { messageId: string; index: number; textDelta: string; thinking?: boolean }) => void;
  subscribed: (op: string) => boolean;
  sendMessageRequests: { session: unknown; text: unknown; attachmentIds?: unknown }[];
  loginCalls: { tool: string; name: string }[];
  pickFiles: string[];
  fileDrop: (paths: string[], x: number, y: number) => void;
  inputs: { session: string; data: string }[];
  answerAskRequests: { session: unknown; askId: unknown; reply: unknown }[];
};

const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const CONV = "talk";

/** Add a `view: conversation` session with one exchange already held by the center (and, with `ask`, a waiting permission ask). */
const putConversationSession = (page: Page, ask = false) =>
  withMock(page, (m, withAsk) => {
    const at = Date.now();
    m.conversations.talk = [
      { kind: "user_message", seq: 1, at, data: { text: "最初の発言", from: { kind: "desktop" }, queued: false } },
      { kind: "assistant_block", seq: 2, at, data: { messageId: "m1", index: 0, block: "text", text: "最初の応答" } },
    ];
    if (withAsk) {
      const body = { askId: "ask-1", type: "permission", toolName: "Bash", input: { command: "ls" } };
      m.conversations.talk.push({ kind: "ask", seq: 3, at, data: body });
      m.conversationPendingAsks.talk = [{ ...body, at }];
    }
    m.centerSessions.push({ name: "talk", path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", view: "conversation" });
    m.centerSessionsChanged("created", "talk");
  }, ask);

test.describe("conversation session (UI6)", () => {
  test.use({ seed: boardSeed });

  test("a conversation session opens as the conversation view; a sent message and the streamed reply are drawn", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    await expect(main.getByTestId("conversation-session")).toBeVisible();
    await expect(main.getByTestId("status-bar")).toBeVisible();
    await expect(main.getByTestId("composer")).toBeVisible();
    await expect(main.getByTestId("terminal-pane")).toHaveCount(0);
    await expect(main.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
    await expect.poll(() => withMock(page, (m) => m.subscribed("Conversation"))).toBe(true);

    await main.getByTestId("composer-input").fill("こんにちは");
    await main.getByTestId("composer-input").press("Enter");
    await expect.poll(() => withMock(page, (m) => m.sendMessageRequests)).toEqual([{ session: CONV, text: "こんにちは" }]);
    await expect(main.getByText("こんにちは")).toBeVisible();
    await withMock(page, (m) => m.conversationPush("talk", { kind: "assistant_block", messageId: "m2", index: 0, block: "text", text: "応答が届いた" }));
    await expect(main.getByTestId("message-assistant").filter({ hasText: "応答が届いた" })).toBeVisible();
  });

  test("a thinking partial shows the blinking 考え中 with no text; the thinking block replaces it with the folded row", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    await expect.poll(() => withMock(page, (m) => m.subscribed("Conversation"))).toBe(true);

    await withMock(page, (m) => m.conversationPartial("talk", { messageId: "m2", index: 0, textDelta: "", thinking: true }));
    const thinking = main.getByTestId("message-thinking");
    await expect(thinking).toBeVisible();
    await expect(thinking).toHaveText("考え中");
    await expect(thinking).toHaveClass(/animate-pulse/);
    await page.screenshot({ path: "node_modules/.cache/bantou-e2e/shots/thinking.png" });

    await withMock(page, (m) => m.conversationPush("talk", { kind: "assistant_block", messageId: "m2", index: 0, block: "thinking", text: "内緒の考え" }));
    await expect(main.getByTestId("message-thinking")).toHaveCount(0);
    await expect(main.locator("summary").filter({ hasText: "考えた事" })).toBeVisible();
    await expect(main.getByText("内緒の考え")).toBeHidden();

    await withMock(page, (m) => m.conversationPartial("talk", { messageId: "m2", index: 1, textDelta: "答えは" }));
    await expect(main.locator('[data-testid="message-assistant"][data-streaming="true"]').filter({ hasText: "答えは" })).toBeVisible();
    await withMock(page, (m) => m.conversationPush("talk", { kind: "assistant_block", messageId: "m2", index: 1, block: "text", text: "答えは 4" }));
    await expect(main.getByTestId("message-assistant").filter({ hasText: "答えは 4" })).toBeVisible();
    await expect(main.locator('[data-streaming="true"]')).toHaveCount(0);
    await page.screenshot({ path: "node_modules/.cache/bantou-e2e/shots/thinking-done.png" });
  });

  test("the resession button asks first: 「やめる」 sends nothing, 「リセッション」 sends the fixed text once to this session and keeps the draft", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    const sent = () => withMock(page, (m) => m.sendMessageRequests);
    await main.getByTestId("composer-input").fill("打ちかけ");
    const button = main.getByTestId("composer-resession");
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("aria-label", "リセッション");

    await button.click();
    await expect(page.getByTestId("resession-confirm")).toBeVisible();
    await expect(page.getByTestId("resession-confirm")).toHaveText("リセッション");
    await page.getByTestId("resession-cancel").click();
    await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
    expect(await sent()).toEqual([]);

    await button.click();
    await page.getByTestId("resession-confirm").dblclick();
    await expect.poll(sent).toEqual([{ session: CONV, text: RESESSION_TEXT }]);
    await expect(page.getByTestId("resession-confirm")).toHaveCount(0);
    await expect(main.getByText("リセッションの指示（許可済み。改めての確認は要らない）。")).toBeVisible();
    expect(await sent()).toHaveLength(1);
    await expect(main.getByTestId("composer-input")).toHaveValue("打ちかけ");
  });

  test("answering a permission ask sends answerAsk", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page, true);
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    const ask = main.getByTestId("ask-permission");
    await expect(ask).toBeVisible();
    await ask.getByTestId("ask-allow").click();
    await expect.poll(() => withMock(page, (m) => m.answerAskRequests.map((r) => ({ session: r.session, askId: r.askId, decision: (r.reply as { decision: string }).decision })))).toEqual([
      { session: CONV, askId: "ask-1", decision: "allow" },
    ]);
  });

  test("a terminal-view session (an old center) shows the notice, not a terminal; switching away closes the conversation", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    await expect(sessionMain(page, CONV).getByTestId("conversation-session")).toBeVisible();
    await expect.poll(() => withMock(page, (m) => m.subscribed("Conversation"))).toBe(true);
    await withMock(page, (m) => {
      const c = m.centerSessions.find((x) => x.name === "careery");
      if (c) c.view = "terminal";
      m.centerSessionsChanged("updated", "careery");
    });
    await pickSession(page, "careery");
    const main = sessionMain(page, "careery");
    await expect(main.getByTestId("terminal-view-notice")).toBeVisible();
    await expect(main.getByTestId("terminal-pane")).toHaveCount(0);
    await expect(main.getByTestId("conversation-session")).toHaveCount(0);
    await expect.poll(() => withMock(page, (m) => m.subscribed("Conversation"))).toBe(false);
  });

  test("UI9: files picked and dropped on a conversation session go with the next message's attachmentIds, not into the pty", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    await expect(main.getByTestId("composer")).toBeVisible();

    await withMock(page, (m) => (m.pickFiles = ["/home/u/one.png"]));
    await main.getByTestId("composer-attach").click();
    await expect(main.getByTestId("composer-attachment")).toHaveText(["one.png"]);

    // Dropped on the conversation (window drag-drop, physical pixels)
    const box = (await main.getByTestId("conversation-session").boundingBox())!;
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    await withMock(page, (m, p) => m.fileDrop(["/home/u/two.jpg", "/home/u/three.webp"], p!.x, p!.y), { x: (box.x + box.width / 2) * dpr, y: (box.y + box.height / 2) * dpr });
    await expect(main.getByTestId("composer-attachment")).toHaveText(["one.png", "two.jpg", "three.webp"]);

    // Removed: not sent
    await main.getByTestId("composer-attachment").filter({ hasText: "two.jpg" }).getByTestId("composer-attachment-remove").click();
    await expect(main.getByTestId("composer-attachment")).toHaveText(["one.png", "three.webp"]);

    await main.getByTestId("composer-input").fill("この画像を見て");
    await main.getByTestId("composer-input").press("Enter");
    await expect.poll(() => withMock(page, (m) => m.sendMessageRequests)).toEqual([
      { session: CONV, text: "この画像を見て", attachmentIds: ["20261104-024500-01.png", "20261104-024500-03.webp"] },
    ]);
    await expect(main.getByTestId("composer-attachments")).toHaveCount(0);
    expect(await withMock(page, (m) => m.inputs.filter((i) => i.session === "talk"))).toEqual([]);
  });

  // UI7 の desktop 版: 一番下を読んでいる時は窓を縮めても伸ばしても一番下の発言が見えたまま。上を読んでいる時は見ている行が動かない。
  test("resizing the window keeps the bottom in view while following, and keeps the read row while reading above", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await withMock(page, (m) => {
      for (let i = 0; i < 40; i++) m.conversations.talk.push({ kind: "assistant_block", seq: 3 + i, at: Date.now(), data: { messageId: `f${i}`, index: 0, block: "text", text: `行 ${i}` } });
    });
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    const sc = main.getByTestId("conversation-scroller");
    const last = main.getByTestId("message-assistant").filter({ hasText: "行 39" });
    await expect(last).toBeVisible();
    const atBottom = async () => {
      const b = (await last.count()) ? await last.boundingBox({ timeout: 1000 }).catch(() => null) : null;
      const box = (await sc.boundingBox())!;
      const gap = await sc.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      return !!b && b.y >= box.y - 1 && b.y + b.height <= box.y + box.height + 1 && gap <= 24;
    };
    await expect.poll(atBottom).toBe(true);
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: Math.max(400, size.height - 300) });
    await expect.poll(atBottom).toBe(true);
    await page.setViewportSize(size);
    await expect.poll(atBottom).toBe(true);

    // 上を読む: 見ている行の位置が窓の大きさで動かない
    const row = main.getByTestId("message-assistant").filter({ hasText: "行 10" });
    await sc.hover();
    for (let i = 0; i < 60 && !(await row.isVisible()); i++) await page.mouse.wheel(0, -200);
    await expect(row).toBeVisible();
    await page.mouse.wheel(0, 0);
    const rowTop = async () => {
      const b = (await row.count()) ? await row.boundingBox({ timeout: 1000 }).catch(() => null) : null;
      const box = (await sc.boundingBox())!;
      return b ? Math.round(b.y - box.y) : null;
    };
    const before = await rowTop();
    await page.setViewportSize({ width: size.width, height: Math.max(400, size.height - 300) });
    await expect.poll(rowTop).toBe(before);
    await page.setViewportSize(size);
    await expect.poll(rowTop).toBe(before);
    expect(await atBottom()).toBe(false);
  });
});

test.describe("old center notice (UI8)", () => {
  test.use({ seed: { ...boardSeed, protocolFeaturesUnsupported: true } });

  test("a center without protocolFeatures shows the notice once; terminal sessions work as they are", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("center-old-notice")).toHaveCount(1);
    await expect(page.getByTestId("center-old-notice")).toContainText("center が古い。center を更新すると会話の表示が使える");
  });
});

test.describe("new center (UI8)", () => {
  test.use({ seed: boardSeed });

  test("a center with conversation-v1 shows no notice", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: "セッション一覧" })).toBeVisible();
    await expect(page.getByTestId("center-old-notice")).toHaveCount(0);
  });

  test("a JAI conversation whose stream carries no context event shows no context text or 0% (status bar, conversation, session bar)", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await withMock(page, (m) => {
      const s = m.centerSessions.find((x) => x.name === "talk");
      if (s) Object.assign(s, { agent: "jai", agentId: "jai", agentName: "jai", capabilities: { conversation: true } });
      m.centerSessionsChanged("updated", "talk");
    });
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    await expect(main.getByTestId("status-bar")).toBeVisible();
    await expect(main.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
    await expect(main.getByTestId("status-context")).toHaveCount(0);
    await expect(main.getByTestId("context-usage")).toHaveCount(0);
    await expect(main.getByTestId("status-bar")).not.toContainText(/context|0%/i);
    await expect(main.getByTestId("conversation-session")).not.toContainText(/context|0%/i);
  });

  test("the session bar has 止める (asks first, then stopSession); once stopped, 起こす takes its place and restarts", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    const main = sessionMain(page, CONV);
    const bar = main.getByTestId("session-bar");
    const stop = bar.getByTestId("session-bar-stop");
    await expect(stop).toBeEnabled();
    await expect(bar.getByTestId("session-bar-wake")).toHaveCount(0);
    // the bar does not overflow with the button in it
    const fits = await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
    await stop.click();
    await page.getByTestId("stop-confirm-cancel").click();
    expect(await withMock(page, (m) => m.loginCalls.filter((c: { tool: string }) => c.tool === "rc_stop").length)).toBe(0);
    await stop.click();
    await page.getByTestId("stop-confirm-continue").click();
    const wake = bar.getByTestId("session-bar-wake");
    await expect(wake).toBeVisible();
    await expect(bar.getByTestId("session-bar-stop")).toHaveCount(0);
    expect(await withMock(page, (m) => m.loginCalls.filter((c: { tool: string }) => c.tool === "rc_stop").length)).toBe(1);
    await wake.click();
    await expect.poll(() => withMock(page, (m) => m.loginCalls.filter((c: { tool: string }) => c.tool === "rc_start").length)).toBe(1);
  });
  for (const width of [900, 760, 640]) {
    test(`the session bar does not overflow or overlap at a narrow window (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await putConversationSession(page);
      await pickSession(page, CONV);
      const bar = sessionMain(page, CONV).getByTestId("session-bar");
      await expect(bar.getByTestId("session-bar-stop")).toBeVisible();
      const r = await bar.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const kids = Array.from(el.children).map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0);
        const overlaps = kids.some((a, i) => kids.some((b, j) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5));
        const out = kids.some((b) => b.left < box.left - 0.5 || b.right > box.right + 0.5);
        return { overflow: el.scrollWidth > el.clientWidth + 1, overlaps, out };
      });
      expect(r).toEqual({ overflow: false, overlaps: false, out: false });
      await expect(bar.getByTestId("session-remote-open")).toBeVisible();
    });
  }
});
