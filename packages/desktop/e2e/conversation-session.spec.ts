// UI6: a `view: conversation` session opens as the conversation view (status bar + conversation + composer); a terminal session
// stays a terminal. The fake center answers conversationPage / pendingAsks / sendMessage / answerAsk and feeds the conversation subscription.
import type { Page } from "@playwright/test";

import { expect, pickSession, sessionMain, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  conversations: Record<string, { kind: string; seq: number; at: number; data: Record<string, unknown> }[]>;
  conversationPendingAsks: Record<string, Record<string, unknown>[]>;
  conversationPush: (session: string, body: Record<string, unknown>) => void;
  subscribed: (op: string) => boolean;
  sendMessageRequests: { session: unknown; text: unknown; attachmentIds?: unknown }[];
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
    await main.getByTestId("composer-send").click();
    await expect.poll(() => withMock(page, (m) => m.sendMessageRequests)).toEqual([{ session: CONV, text: "こんにちは" }]);
    await expect(main.getByText("こんにちは")).toBeVisible();
    await withMock(page, (m) => m.conversationPush("talk", { kind: "assistant_block", messageId: "m2", index: 0, block: "text", text: "応答が届いた" }));
    await expect(main.getByTestId("message-assistant").filter({ hasText: "応答が届いた" })).toBeVisible();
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

  test("a terminal session still opens as the terminal; switching away closes the conversation", async ({ page }) => {
    await page.goto("/");
    await putConversationSession(page);
    await pickSession(page, CONV);
    await expect(sessionMain(page, CONV).getByTestId("conversation-session")).toBeVisible();
    await expect.poll(() => withMock(page, (m) => m.subscribed("Conversation"))).toBe(true);
    await pickSession(page, "careery");
    const main = sessionMain(page, "careery");
    await expect(main.getByTestId("terminal-pane")).toBeVisible();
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
    await main.getByTestId("composer-send").click();
    await expect.poll(() => withMock(page, (m) => m.sendMessageRequests)).toEqual([
      { session: CONV, text: "この画像を見て", attachmentIds: ["20261104-024500-01.png", "20261104-024500-03.webp"] },
    ]);
    await expect(main.getByTestId("composer-attachments")).toHaveCount(0);
    expect(await withMock(page, (m) => m.inputs.filter((i) => i.session === "talk"))).toEqual([]);
  });
});
