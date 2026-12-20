// AP13-5: the model line of a session's settings (name + whose choice + not selectable now) and the notice of an automatic move by an agent's removal.
import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[]; centerSessionsChanged: (r?: string | null, n?: string | null) => void; feedSubs: (op: string, data: unknown) => void; subscribed: (op: string) => boolean };
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a), [fn.toString(), arg] as [string, A | undefined]) as Promise<T>;
const put = (page: Page, e: Record<string, unknown>) =>
  withMock(page, (m, x) => { m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x }); m.centerSessionsChanged("changed", x.name as string); }, e);

test.describe("session model from the center's rule", () => {
  test.use({ seed: boardSeed });
  for (const [label, size] of [["PC", { width: 1280, height: 800 }], ["390", { width: 390, height: 800 }], ["320", { width: 320, height: 700 }]] as const) {
    test(`${label}: shows the label, whose choice it is, and the unlisted saved value`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/");
      await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
      await put(page, { name: "ml", model: null, modelId: "opus", modelLabel: "Opus", modelListed: true, modelSource: "DEFAULT" });
      await pickSession(page, "ml");
      await page.locator('[data-testid=session-settings-open][data-name="ml"]').click();
      const dlg = page.getByTestId("settings-dialog");
      await expect(dlg.getByTestId("settings-model-current")).toContainText("Opus（既定）");
      await expect(dlg.getByTestId("settings-model-default")).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(dlg).toBeHidden();
      await put(page, { name: "mu", model: "old-x", modelId: "old-x", modelLabel: null, modelListed: false, modelSource: "OVERRIDE" });
      await pickSession(page, "mu");
      await page.locator('[data-testid=session-settings-open][data-name="mu"]').click();
      await expect(page.getByTestId("settings-dialog").getByTestId("settings-model-current")).toContainText("このセッションだけの指定）。今は選べません");
    });
  }

  test("the automatic move by an agent's removal is told once; a user's change is not", async ({ page }) => {
    await page.goto("/");
    await put(page, { name: "mv", model: null, agentName: "Codex", modelId: "gpt-5", modelLabel: "gpt-5", modelListed: true, modelSource: "DEFAULT" });
    // an event sent before the stream is open reaches nobody (the screen reads the list when it opens)
    await expect(page.locator('[data-testid=side-row][data-name="mv"]')).toBeVisible();
    await expect.poll(() => withMock(page, (m) => m.subscribed("SessionsChanged"))).toBe(true);
    // the user's own change: the row shows it (the list was read again after the event), and nothing is told
    await withMock(page, (m) => {
      const s = m.centerSessions.find((x) => x.name === "mv")!;
      s.activity = "working";
      m.feedSubs("SessionsChanged", { sessionsChanged: { reason: "updated", name: "mv", detail: null, cause: null } });
    });
    await expect(page.getByTestId("session-activity-summary-progress")).toHaveAttribute("data-count", "1");
    await expect(page.getByText("エージェントを外したので")).toHaveCount(0);
    await withMock(page, (m) => m.feedSubs("SessionsChanged", { sessionsChanged: { reason: "updated", name: "mv", detail: null, cause: "agent-deleted" } }));
    // exact: the toast's title alone (its copy for screen readers has more text); once, so the first event told nothing late either
    await expect(page.getByText("エージェントを外したので、mv のエージェントを Codex（gpt-5）に替えました", { exact: true })).toHaveCount(1);
    await expect(page.getByText("エージェントを外したので、mv のエージェントを Codex（gpt-5）に替えました", { exact: true })).toBeVisible();
  });
});
