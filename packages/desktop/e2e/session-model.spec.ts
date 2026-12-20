// W33: the session's agent + model in its header, and the model of its settings dialog (setSessionModel).
import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  setModelRequests: { name: unknown; model: unknown; restart: unknown; interrupt?: unknown }[];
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

  test("R20 M-b: back to the default right after a model, the old model's name does not stay", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await withMock(page, (m) => {
      m.centerCommonModel = "center-common";
    });
    await putSession(page, { name: "mb", model: null });
    await pickSession(page, "mb");
    const dlg = await openSettings(page, "mb");
    await dlg.getByTestId("settings-model-input-select").selectOption("sonnet");
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-current")).toContainText("sonnet");
    await dlg.getByTestId("settings-model-default").click();
    await expect(dlg.getByTestId("settings-model-done")).toBeVisible();
    await expect(dlg.getByTestId("settings-model-current")).toContainText("既定（center-common）");
    await expect(dlg.getByTestId("settings-model-current")).not.toContainText("sonnet");
  });

  test("R20 L-a: the center's refusal for a model is about the next launch, not a resession", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await withMock(page, (m) => {
      m.setModelRestartRefusal = "未完了の remote の指示が 1 件あるの間は起こし直さない。次の起動から反映する";
    });
    await putSession(page, { name: "la", model: null });
    await pickSession(page, "la");
    const dlg = await openSettings(page, "la");
    await dlg.getByTestId("settings-model-input-select").selectOption("opus");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("次の起動から反映する");
    await expect(dlg.getByTestId("settings-model-done")).not.toContainText("リセッション");
  });

  test("the header shows the model (the default too) and no agent name; saving a model sends name/model/restart and the header follows", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await putSession(page, { name: "m1", model: null });
    await pickSession(page, "m1");
    const mark = page.getByTestId("session-main").getByTestId("session-model-mark");
    await expect(mark.getByTestId("session-model-agent")).toHaveCount(0);
    await expect(mark).not.toContainText("Claude");
    await expect(mark.getByTestId("session-model-name")).toHaveText("既定");

    const dlg = await openSettings(page, "m1");
    await dlg.getByTestId("settings-model-input-select").selectOption("sonnet");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("起こし直した");
    expect(await withMock(page, (m) => m.setModelRequests)).toEqual([{ name: "m1", model: "sonnet", restart: true, interrupt: false }]);
    await expect(mark.getByTestId("session-model-name")).toHaveText("sonnet");

    // back to the default: model null (next launch)
    await dlg.getByTestId("settings-model-when").getByText("次の起動から反映する").click();
    await dlg.getByTestId("settings-model-default").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("次の起動から");
    expect((await withMock(page, (m) => m.setModelRequests))[1]).toEqual({ name: "m1", model: null, restart: false, interrupt: false });
    await expect(mark.getByTestId("session-model-name")).toHaveText("既定");
  });

  test("a working session: 'now' asks once before interrupting; a stopped one only saves", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await putSession(page, { name: "busy", activity: "working", model: null });
    await putSession(page, { name: "off", state: "stopped", pid: null, model: "opus" });
    const dlg = await openSettings(page, "busy");
    await dlg.getByTestId("settings-model-input-select").selectOption("opus");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-confirm")).toBeVisible();
    expect(await withMock(page, (m) => m.setModelRequests)).toEqual([]);
    await dlg.getByTestId("settings-model-confirm-ok").click();
    await expect(dlg.getByTestId("settings-model-done")).toBeVisible();
    expect(await withMock(page, (m) => m.setModelRequests)).toEqual([{ name: "busy", model: "opus", restart: true, interrupt: true }]);
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();

    const off = await openSettings(page, "off");
    await expect(off.getByTestId("settings-model-stopped-note")).toBeVisible();
    await expect(off.getByTestId("settings-model-when")).toHaveCount(0);
    await expect(off.getByTestId("settings-model-current")).toContainText("opus");
  });

  test("the center's refusal is shown in the dialog", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await putSession(page, { name: "bad", model: null });
    await withMock(page, (m) => {
      m.setModelError = "model の名前の形が合わない: a b";
    });
    const dlg = await openSettings(page, "bad");
    await dlg.getByTestId("settings-model-input-select").selectOption("sonnet");
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-error")).toContainText("model の名前の形が合わない");
  });

  test("W38: the default shows the center's common model in brackets; the tooltip says where it comes from", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await withMock(page, (m) => { m.centerCommonModel = "opus"; });
    await putSession(page, { name: "d1", model: null });
    await pickSession(page, "d1");
    const mark = page.getByTestId("session-main").getByTestId("session-model-mark");
    await expect(mark.getByTestId("session-model-name")).toHaveText("既定（opus）");
    await expect(mark).toHaveAttribute("title", /center 共通の model 設定/);
    const dlg = await openSettings(page, "d1");
    await expect(dlg.getByTestId("settings-model-current")).toHaveText("今: 既定（opus）");
  });

  test("W38: an older center (no Session.model): there is no mark (no agent name any more), the dialog's field is off with the reason", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await withMock(page, (m) => { m.centerWithoutModel = true; });
    await putSession(page, { name: "old1" });
    await pickSession(page, "old1");
    const mark = page.getByTestId("session-main").getByTestId("session-model-mark");
    await expect(mark).toHaveCount(0);
    await expect(page.getByTestId("session-main").getByTestId("session-bar-name")).toHaveText("old1");
    await page.locator('[data-testid=session-settings-open][data-name="old1"]').click();
    const dlg = page.getByTestId("settings-dialog").getByTestId("settings-model");
    await expect(dlg.getByTestId("settings-model-input-select")).toBeDisabled();
    await expect(dlg).toContainText("center の更新が要る");
  });

  test("W38: a session the center cannot re-launch now: 'now' is off with the reason; the center's refusal is shown after a save", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await putSession(page, { name: "ask1", activity: "needs-input", model: null });
    let dlg = await openSettings(page, "ask1");
    await expect(dlg.getByTestId("settings-model-restart-blocked")).toContainText("今は起こし直せない（許可や問いの返答待ち（needs-input））");
    await page.keyboard.press("Escape");
    await putSession(page, { name: "rf1", model: null });
    await withMock(page, (m) => { m.setModelRestartRefusal = "未完了の remote の指示が 1 件ある。終わってから申告する"; });
    dlg = await openSettings(page, "rf1");
    await dlg.getByTestId("settings-model-input-select").selectOption("sonnet");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("今は起こし直せない（未完了の remote の指示が 1 件ある");
    await expect(dlg.getByTestId("settings-model-done")).toContainText("次の起動から反映する");
    await expect(dlg.getByTestId("settings-model-current")).toHaveText("今: sonnet");
  });
});

// W39 (L5): the header at a 800px window. A long session name keeps its room; the mark gives way first (down to its icon, the full text in the title).
test.describe("session model header at 800px (W39)", () => {
  test.use({ seed: boardSeed, viewport: { width: 800, height: 700 } });
  const LONG_NAME = "long-session-name-forty-characters-00040";
  const LONG_MODEL = "claude-model-name-that-is-sixty-characters-long-0123456789ab";

  for (const [label, row, common] of [
    ["short name + default", { name: "s1", model: null }, "opus"],
    ["long name + long model", { name: LONG_NAME, model: LONG_MODEL }, null],
    ["long name + default (long common model)", { name: LONG_NAME, model: null }, LONG_MODEL],
  ] as const) {
    test(label, async ({ page }) => {
      await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
      await withMock(page, (m, c) => { m.centerCommonModel = c; }, common);
      await putSession(page, { ...row });
      await pickSession(page, row.name);
      const bar = page.getByTestId("session-main").getByTestId("session-bar");
      const mark = bar.getByTestId("session-model-mark");
      await expect(mark).toBeVisible();
      const name = await bar.getByTestId("session-bar-name").evaluate((el) => ({ cw: el.clientWidth, sw: el.scrollWidth }));
      if (row.name === "s1") expect(name.cw).toBeGreaterThanOrEqual(name.sw);
      else expect(name.cw).toBeGreaterThanOrEqual(80);
      const b = (await bar.boundingBox())!;
      const m = (await mark.boundingBox())!;
      const r = (await bar.getByTestId("session-remote-open").boundingBox())!;
      console.log(`desktop 800 ${label}: name=${JSON.stringify(name)} bar=${Math.round(b.width)}x${Math.round(b.height)} mark=${Math.round(m.width)}`);
      expect(b.height).toBeLessThanOrEqual(40);
      expect(m.width).toBeGreaterThanOrEqual(20);
      expect(m.x + m.width).toBeLessThanOrEqual(b.x + b.width);
      expect(r.x).toBeGreaterThanOrEqual(m.x + m.width);
      expect(r.x + r.width).toBeLessThanOrEqual(800);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      if (common === "opus") await expect(mark.getByTestId("session-model-name")).toHaveText("既定（opus）");
    });
  }
});

// R22: a named agent with a long name (40 characters) in the header: the session name keeps 80px, no sideways scroll, the full name in the title.
for (const width of [320, 800]) {
  test.describe(`session model header with a long agent name at ${width}px (R22)`, () => {
    test.use({ seed: boardSeed, viewport: { width, height: 700 } });
    const LONG_AGENT = "named-agent-with-a-long-name-forty-chars";
    test("the mark's title has the agent's full name", async ({ page }) => {
      await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
      await putSession(page, { name: "la1", model: null, agent: "claude", agentId: "a9", agentName: LONG_AGENT });
      await pickSession(page, "la1");
      const bar = page.getByTestId("session-main").getByTestId("session-bar");
      const mark = bar.getByTestId("session-model-mark");
      await expect(mark).toBeVisible();
      await expect(mark).toHaveAttribute("title", new RegExp(LONG_AGENT));
      await expect(mark).toHaveAttribute("aria-label", new RegExp(LONG_AGENT));
      const name = await bar.getByTestId("session-bar-name").evaluate((el) => ({ cw: el.clientWidth, sw: el.scrollWidth }));
      expect(name.cw).toBeGreaterThanOrEqual(Math.min(80, name.sw));
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}
