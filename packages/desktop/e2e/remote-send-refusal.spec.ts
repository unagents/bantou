// #43: why a remote launch stopped is readable in the conversation (a remote_send tool result with isError), folded or open.
import type { Page } from "@playwright/test";

import { expect, pickSession, sessionMain, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[]; centerSessionsChanged: (r?: string | null, n?: string | null) => void; conversations: Record<string, unknown[]> };
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const REASONS = [
  "[unreachable] server「s1」から server-info の答えが無い。送らない",
  "[unsupported-server] server「s1」は古く、エージェント・モデルの選択に対応しない。送らない",
  "[unknown-plugin] server「s1」に「x」というエージェントが無い。送らない",
  "[unknown-model] server「s1」の「claude」に、モデル「zz」が無い。送らない（選び直すか、選択を消す）",
  "[model-conflict] 選んだモデルと model の指定が食い違う。送らない",
  "server が受けた後で断った: モデルを起動できない",
];

test.describe("remote_send refusal in the conversation (#43)", () => {
  test.use({ seed: boardSeed });
  for (const [width, height] of [[1280, 800], [390, 800], [320, 700]]) {
    test(`every refusal reason is readable, with the error mark, at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await withMock(page, (m, reasons) => {
        const at = Date.now();
        const ev: unknown[] = [{ kind: "user_message", seq: 1, at, data: { text: "送って", from: { kind: "desktop" }, queued: false } }];
        reasons.forEach((r, i) => {
          ev.push({ kind: "tool_call", seq: 2 + i * 2, at, data: { toolUseId: `t${i}`, name: "mcp__bantou__remote_send", input: { server: "s1", prompt: "x" } } });
          ev.push({ kind: "tool_result", seq: 3 + i * 2, at, data: { toolUseId: `t${i}`, content: r, isError: true } });
        });
        m.conversations.talk = ev;
        m.centerSessions.push({ name: "talk", path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", view: "conversation" });
        m.centerSessionsChanged("created", "talk");
      }, REASONS);
      await pickSession(page, "talk");
      const main = sessionMain(page, "talk");
      for (const r of REASONS) {
        const el = main.getByTestId("tool-call-reason").filter({ hasText: r.slice(0, 20) });
        await expect(el).toBeVisible();
      }
      await expect(main.getByTestId("tool-run-failed")).toContainText("失敗 6");
      await main.getByTestId("tool-run-line").click();
      await expect(main.getByTestId("tool-call-state").first()).toContainText("失敗");
      const over = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(over).toBe(false);
    });
  }
});
