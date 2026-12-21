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

/** The tool result's body (the Center's sentence, for the cap's model) and what the folded line says (what to do first). */
const REASONS: [string, string][] = [
  ["[unreachable] server「s1」の今の能力が分からない: server-info の答えが 5 秒の内に無い（切れている・時間切れ）。選んだエージェントを照らせないので送らない", "server が動いているか確かめて、もう一度送ってください。応答を確かめられません（s1）"],
  ["[unsupported-server] server「s1」はエージェントの選択に対応していない（能力の通知が無い）。選択を送ると黙って Claude が起動し得るので送らない", "server か center を更新するか、設定の「リモート実行」の選択を消してください。古くて使えません（s1）"],
  ["[unknown-plugin] server「s1」が今動かせるエージェントに「x」が無い。送らない（選び直すか、選択を消す）", "設定の「リモート実行」で選び直してください。選んだエージェントがありません（s1）"],
  ["[unknown-model] server「s1」の「claude」に、モデル「zz」が無い。送らない（選び直すか、選択を消す）", "設定の「リモート実行」で選び直してください。選んだモデルがありません（s1）"],
  ["[unreadable] server「s1」のエージェントの選択の記録を読めない。黙って Claude を起動しないように、この server には送らない。設定の画面で、この server の選択を選び直すか、消すと直る", "設定の「リモート実行」で、読めない設定を消すか、選び直してください（s1）"],
  ["[model-conflict] server「s1」にはこの session のエージェントの選択（claude / opus）が在るので、model の引数は付けられない", "設定の「リモート実行」の選択を消すか、モデルの指定を外して送ってください。両方が指定されています（s1）"],
  ["この session の servers に無い: s1（session=talk, servers=[s2]）", "設定の「使う server」に入れてください。この session の使う server に入っていません（s1）"],
  // a reason this screen does not know: the sentence as it is
  ["server が受けた後で断った: モデルを起動できない", "server が受けた後で断った: モデルを起動できない"],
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
      }, REASONS.map(([body]) => body));
      await pickSession(page, "talk");
      const main = sessionMain(page, "talk");
      const whole = async () => {
        const lines = main.getByTestId("tool-call-reason");
        await expect(lines).toHaveText(REASONS.map(([, shown]) => shown));
        // folded to 3 lines, yet nothing is cut off
        expect(await lines.evaluateAll((els) => els.filter((e) => e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent))).toEqual([]);
      };
      await whole();
      await expect(main.getByTestId("tool-run-failed")).toContainText(`失敗 ${REASONS.length}`);
      await main.getByTestId("tool-run-line").click();
      await expect(main.getByTestId("tool-call-state").first()).toContainText("失敗");
      await whole();
      // opened: the body itself, unchanged (what the cap's model read)
      await main.getByTestId("tool-call-line").first().click();
      await expect(main.getByTestId("tool-call-result").first()).toHaveText(REASONS[0]![0]);
      await expect(main.getByTestId("tool-call-reason")).toHaveCount(REASONS.length - 1);
      const over = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(over).toBe(false);
    });
  }
});
