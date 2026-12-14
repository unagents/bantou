// W33: the session's agent + model in its header, and the model of its settings dialog (setSessionModel).
import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  setModelRequests: { name: unknown; model: unknown; restart: unknown }[];
  setModelError: string | null;
  setModelRestartRefusal: string | null;
  centerCommonModel: string | null;
  centerWithoutModel: boolean;
};

const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const putSession = (page: Page, e: Record<string, unknown>) =>
  withMock(page, (m, x) => {
    m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x });
    m.centerSessionsChanged("changed", x.name as string);
  }, e);

const openSettings = async (page: Page, name: string) => {
  await page.locator(`[data-testid=session-settings-open][data-name="${name}"]`).click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-model")).toBeVisible();
  return dlg;
};

test.describe("session model (W33)", () => {
  test.use({ seed: boardSeed });

  test("the header shows the agent and the model (the default too); saving a model sends name/model/restart and the header follows", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "m1", model: null });
    await pickSession(page, "m1");
    const mark = page.getByTestId("session-main").getByTestId("session-model-mark");
    await expect(mark.getByTestId("session-model-agent")).toHaveText("Claude");
    await expect(mark.getByTestId("session-model-name")).toHaveText("既定");

    const dlg = await openSettings(page, "m1");
    await dlg.getByTestId("settings-model-input").fill("sonnet");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("起こし直した");
    expect(await withMock(page, (m) => m.setModelRequests)).toEqual([{ name: "m1", model: "sonnet", restart: true }]);
    await expect(mark.getByTestId("session-model-name")).toHaveText("sonnet");

    // back to the default: model null (next launch)
    await dlg.getByTestId("settings-model-when").getByText("次の起動から反映する").click();
    await dlg.getByTestId("settings-model-default").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("次の起動から");
    expect((await withMock(page, (m) => m.setModelRequests))[1]).toEqual({ name: "m1", model: null, restart: false });
    await expect(mark.getByTestId("session-model-name")).toHaveText("既定");
  });

  test("a working session: 'now' asks once before interrupting; a stopped one only saves", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "busy", activity: "working", model: null });
    await putSession(page, { name: "off", state: "stopped", pid: null, model: "opus" });
    const dlg = await openSettings(page, "busy");
    await dlg.getByTestId("settings-model-input").fill("opus");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-confirm")).toBeVisible();
    expect(await withMock(page, (m) => m.setModelRequests)).toEqual([]);
    await dlg.getByTestId("settings-model-confirm-ok").click();
    await expect(dlg.getByTestId("settings-model-done")).toBeVisible();
    expect(await withMock(page, (m) => m.setModelRequests)).toEqual([{ name: "busy", model: "opus", restart: true }]);
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();

    const off = await openSettings(page, "off");
    await expect(off.getByTestId("settings-model-stopped-note")).toBeVisible();
    await expect(off.getByTestId("settings-model-when")).toHaveCount(0);
    await expect(off.getByTestId("settings-model-current")).toContainText("opus");
  });

  test("the center's refusal is shown in the dialog", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "bad", model: null });
    await withMock(page, (m) => {
      m.setModelError = "model の名前の形が合わない: a b";
    });
    const dlg = await openSettings(page, "bad");
    await dlg.getByTestId("settings-model-input").fill("a b");
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-error")).toContainText("model の名前の形が合わない");
  });

  test("W38: the default shows the center's common model in brackets; the tooltip says where it comes from", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => { m.centerCommonModel = "opus"; });
    await putSession(page, { name: "d1", model: null });
    await pickSession(page, "d1");
    const mark = page.getByTestId("session-main").getByTestId("session-model-mark");
    await expect(mark.getByTestId("session-model-name")).toHaveText("既定（opus）");
    await expect(mark).toHaveAttribute("title", /center 共通の model 設定/);
    const dlg = await openSettings(page, "d1");
    await expect(dlg.getByTestId("settings-model-current")).toHaveText("今: 既定（opus）");
  });

  test("W38: an older center (no Session.model): the mark is the agent only, the dialog's field is off with the reason", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => { m.centerWithoutModel = true; });
    await putSession(page, { name: "old1" });
    await pickSession(page, "old1");
    const mark = page.getByTestId("session-main").getByTestId("session-model-mark");
    await expect(mark.getByTestId("session-model-agent")).toHaveText("Claude");
    await expect(mark.getByTestId("session-model-name")).toHaveCount(0);
    await page.locator('[data-testid=session-settings-open][data-name="old1"]').click();
    const dlg = page.getByTestId("settings-dialog").getByTestId("settings-model");
    await expect(dlg.getByTestId("settings-model-input")).toBeDisabled();
    await expect(dlg).toContainText("center の更新が要る");
  });

  test("W38: a session the center cannot re-launch now: 'now' is off with the reason; the center's refusal is shown after a save", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "ask1", activity: "needs-input", model: null });
    let dlg = await openSettings(page, "ask1");
    await expect(dlg.getByTestId("settings-model-restart-blocked")).toContainText("今は起こし直せない（許可や問いの返答待ち（needs-input））");
    await page.keyboard.press("Escape");
    await putSession(page, { name: "rf1", model: null });
    await withMock(page, (m) => { m.setModelRestartRefusal = "未完了の remote の指示が 1 件ある。終わってから申告する"; });
    dlg = await openSettings(page, "rf1");
    await dlg.getByTestId("settings-model-input").fill("sonnet");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("今は起こし直せない（未完了の remote の指示が 1 件ある");
    await expect(dlg.getByTestId("settings-model-done")).toContainText("次の起動から反映する");
    await expect(dlg.getByTestId("settings-model-current")).toHaveText("今: sonnet");
  });
});
