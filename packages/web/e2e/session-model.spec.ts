import { test, expect, openPhoneActions } from "./fixtures";
import type { Page } from "@playwright/test";
import { MODEL_KINDS } from "../../ui/e2e/agent-model.shared";

// W33: the session's agent and model in its header (phone width), and the model changed from the settings dialog.
test.use({ viewport: { width: 390, height: 844 } });

const set = (stack: { center: { tools: Map<string, unknown> } }, rows: Record<string, unknown>[]) => stack.center.tools.set("session_list", rows);
const mark = (page: Page) => page.getByTestId("session-bar").getByTestId("session-model-mark");
const box = async (page: Page, id: string) => {
  const b = (await page.getByTestId(id).first().boundingBox())!;
  return { y: Math.round(b.y), x: Math.round(b.x), h: Math.round(b.height), w: Math.round(b.width) };
};

test.describe("phone: the session's model", () => {
  test.beforeEach(({ stack }) => { stack.center.tools.set("agent_list", MODEL_KINDS); stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentsModel(true); });
  test.afterEach(({ stack }) => { stack.center.tools.delete("set_model_error"); stack.center.tools.delete("agent_list"); });

  test("the header shows the agent and the model (the default too), in one line", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }, { name: "beta", state: "connected", agent: "codex", capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "none" }, model: "gpt-5" }]);
    await page.goto("/s/alpha");
    await expect(mark(page)).toBeVisible();
    await expect(mark(page).getByTestId("session-model-agent")).toHaveCount(0);
    await expect(mark(page)).not.toContainText("Claude");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
    const bar = await box(page, "session-bar");
    const name = await box(page, "session-bar-name");
    const m = await box(page, "session-model-mark");
    // one line: the mark sits on the name's line, the bar is not taller than one row of buttons
    expect(Math.abs(m.y + m.h / 2 - (name.y + name.h / 2))).toBeLessThanOrEqual(2);
    expect(bar.h).toBeLessThanOrEqual(40);
    expect(m.x + m.w).toBeLessThanOrEqual(390);
    // the tabs and the attach button stay where they fit (inside the screen, under the header)
    for (const id of ["phone-tab-chat", "phone-tab-changes", "composer-attach"]) {
      const b = await box(page, id);
      expect(b.x + b.w).toBeLessThanOrEqual(390);
      expect(b.y).toBeGreaterThan(bar.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    console.log(`phone header: bar=${JSON.stringify(bar)} tabs=${JSON.stringify(await box(page, "phone-session-tabs"))} attach=${JSON.stringify(await box(page, "composer-attach"))}`);

    await page.goto("/s/beta");
    await expect(mark(page)).not.toContainText("Codex");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("gpt-5");
  });

  test("a long model name is cut, the header stays one line", async ({ page, stack }) => {
    const long = "claude-some-very-long-model-name-that-does-not-fit-20991231-preview";
    set(stack, [{ name: "alpha", state: "connected", model: long }]);
    await page.goto("/s/alpha");
    await expect(mark(page)).toHaveAttribute("data-model", long);
    const n = page.getByTestId("session-bar").getByTestId("session-model-name");
    expect(await n.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const bar = await box(page, "session-bar");
    expect(bar.h).toBeLessThanOrEqual(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await openPhoneActions(page);
    for (const id of ["session-settings-open", "phone-tab-changes", "composer-attach"]) {
      const b = await box(page, id);
      expect(b.x + b.w).toBeLessThanOrEqual(390);
    }
  });

  test("the settings dialog changes the model (now), and back to the default", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    await page.goto("/s/alpha");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input-select").selectOption("opus");
    await d.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    // D92: the internal id ("opus") must never reach the dialog's text, not even for a moment
    await page.evaluate(() => {
      const w = window as unknown as { __seen: string[] };
      w.__seen = [];
      const dlg = document.querySelector('[role="dialog"]:last-of-type') ?? document.body;
      const grab = () => { const t = (dlg as HTMLElement).innerText; if (/opus/.test(t)) w.__seen.push(t); };
      new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-done")).toContainText("Opus");
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual([]);
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables)).toEqual([{ name: "alpha", model: "opus", restart: true, interrupt: false }]);
    await expect(d.getByTestId("settings-model-current")).toContainText("Opus");
    await d.getByTestId("settings-model-default").click();
    await expect(d.getByTestId("settings-model-current")).toContainText("既定");
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables).at(-1)).toMatchObject({ name: "alpha", model: null });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
  });

  test("R20 M-b: back to the default right after a model, the old model's name does not stay", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    await page.goto("/s/alpha");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input-select").selectOption("sonnet");
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-current")).toContainText("Sonnet");
    await d.getByTestId("settings-model-default").click();
    await expect(d.getByTestId("settings-model-done")).toBeVisible();
    await expect(d.getByTestId("settings-model-current")).toHaveText(/今: 既定/);
    await expect(d.getByTestId("settings-model-current")).not.toContainText("Sonnet");
  });

  test("the header's mark follows a saved model", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    await page.goto("/s/alpha");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input-select").selectOption("sonnet");
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-done")).toContainText("次の起動から");
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables)).toEqual([{ name: "alpha", model: "sonnet", restart: false, interrupt: false }]);
    await page.keyboard.press("Escape");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("sonnet");
  });

  test("the center's error is shown in the dialog", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    stack.center.tools.set("set_model_error", "model を保存できなかった: e2e");
    await page.goto("/s/alpha");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input-select").selectOption("opus");
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-error")).toContainText("model を保存できなかった: e2e");
    await expect(d.getByTestId("settings-model-current")).toContainText("既定");
  });
});

// W39: the same as the desktop's W38 checks, on the web (phone width).
test.describe("phone: the session's model (W39)", () => {
  // the center that knows the model rule and answers the kinds' lists (without it the agents query is refused like an older center's: the dialog then shows "一覧を取れません", not the select)
  test.beforeEach(({ stack }) => { stack.center.tools.set("agent_list", MODEL_KINDS); stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentsModel(true); });
  test.afterEach(({ stack }) => {
    for (const k of ["center_without_model", "set_model_restart_refusal", "agent_list"]) stack.center.tools.delete(k);
  });

  test("the default shows the center's common model in brackets", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected", model: null, effectiveModel: "opus" }]);
    await page.goto("/s/alpha");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
    await expect(mark(page)).toHaveAttribute("title", /center 共通の model 設定.*|今使う model: opus/);
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await expect(d.getByTestId("settings-model-current")).toHaveText("今: 既定（opus）");
  });

  test("an older center (no Session.model): there is no model to mark (the agent's name is not written any more), the field is off with the reason", async ({ page, stack }) => {
    stack.setAgentsModel(false);
    stack.center.tools.set("center_without_model", true as unknown as Record<string, unknown>[]);
    set(stack, [{ name: "old1", state: "connected" }]);
    await page.goto("/s/old1");
    await expect(mark(page)).toHaveCount(0);
    await expect(page.getByTestId("session-bar-name")).toHaveText("old1");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    // what the screen shows: no select, no free input; the reason and what to do in the field (said once), save / default off
    await expect(d.getByTestId("settings-model-input-old")).toContainText("center が古い");
    await expect(d.getByTestId("settings-model-input").locator("input,select,textarea")).toHaveCount(0);
    await expect(d.getByTestId("settings-model-input-old")).toContainText("center を更新すると選べます");
    await expect(d.getByTestId("settings-model")).not.toContainText("center の更新が要る");
    await expect(d.getByTestId("settings-model-save")).toBeDisabled();
    await expect(d.getByTestId("settings-model-default")).toBeDisabled();
    await expect(d.getByTestId("settings-model-current")).toHaveCount(0);
    // the rest of the dialog (name, folder, save) still works; the page has no sideways scroll
    await expect(d.getByRole("textbox", { name: "名前" })).toHaveValue("old1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  test("not re-launched: 'now' is off on a needs-input row; the center's refusal is shown after a save", async ({ page, stack }) => {
    set(stack, [{ name: "ask1", state: "connected", activity: "needs-input" }, { name: "rf1", state: "connected" }]);
    await page.goto("/s/ask1");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    let d = page.getByRole("dialog").last();
    await expect(d.getByTestId("settings-model-restart-blocked")).toContainText("今は起こし直せない（許可や問いの返答待ち）。次の起動から反映する");
    await page.keyboard.press("Escape");
    stack.center.tools.set("set_model_restart_refusal", "未完了の remote の指示が 1 件ある。終わってから申告する" as unknown as Record<string, unknown>[]);
    await page.goto("/s/rf1");
    await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input-select").selectOption("sonnet");
    await d.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-done")).toContainText("今は起こし直せない（未完了の remote の指示が 1 件ある");
    await expect(d.getByTestId("settings-model-done")).toContainText("次の起動から反映する");
    await expect(d.getByTestId("settings-model-current")).toHaveText("今: Sonnet（このセッションだけの指定）");
  });
});

// W39 (L5): the header's layout at 320px and 800px. A long session name keeps its room: the mark is cut first (the model name, then the agent's),
// down to its icon; the full text stays in the title. One line, no sideways scroll, the buttons stay inside the screen.
const LONG_NAME = "long-session-name-forty-characters-00040";
const LONG_MODEL = "claude-model-name-that-is-sixty-characters-long-0123456789ab";
for (const w of [320, 800]) {
  test.describe(`header layout at ${w}px (W39)`, () => {
    test.use({ viewport: { width: w, height: 800 } });
    for (const [label, row] of [
      ["short name + default", { name: "alpha", state: "connected", model: null, effectiveModel: "opus" }],
      ["long name + long model", { name: LONG_NAME, state: "connected", model: LONG_MODEL }],
      ["long name + default (long common model)", { name: LONG_NAME, state: "connected", model: null, effectiveModel: LONG_MODEL }],
    ] as const) {
      test(`${label}: the session name stays readable, the mark gives way`, async ({ page, stack }) => {
        set(stack, [row]);
        await page.goto(`/s/${row.name}`);
        await expect(mark(page)).toBeAttached(); // the phone mark hides whole when it does not fit
        const name = page.getByTestId("session-bar-name");
        const nameW = await name.evaluate((el) => ({ cw: el.clientWidth, sw: el.scrollWidth }));
        // a short name is not cut at all; a long one keeps 80px or more
        if (row.name === "alpha") expect(nameW.cw).toBeGreaterThanOrEqual(nameW.sw);
        else expect(nameW.cw).toBeGreaterThanOrEqual(80);
        await expect(mark(page)).toHaveAttribute("title", row.model ? new RegExp(row.model) : /既定/);
        const bar = await box(page, "session-bar");
        const m = await box(page, "session-model-mark");
        expect(bar.h).toBeLessThanOrEqual(40);
        expect(m.w).toBeGreaterThanOrEqual(20); // at least the icon
        // the phone mark is shown whole (no overlap with the name) or hidden (invisible + inert, not tappable, not read aloud)
        const mb = (await page.getByTestId("session-model-mark-box").boundingBox())!;
        const shown = m.y < mb.y + 4 && m.x + m.w <= mb.x + mb.width + 0.5;
        if (shown) {
          await expect(mark(page)).toBeVisible();
          expect(m.x + m.w).toBeLessThanOrEqual(bar.x + bar.w);
          const n = await box(page, "session-bar-name");
          expect(n.x + n.w).toBeLessThanOrEqual(m.x + 0.5);
        } else {
          await expect(mark(page)).toBeHidden();
          await expect(page.getByTestId("session-model-mark-box")).toHaveAttribute("inert", "");
          await expect(page.getByTestId("session-model-mark-box")).toHaveAttribute("aria-hidden", "true");
        }
        await openPhoneActions(page);
        for (const id of ["session-remote-open", "session-settings-open", "phone-tab-changes", "composer-attach"]) {
          const b = await box(page, id);
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.x + b.w).toBeLessThanOrEqual(w);
        }
        const r = await box(page, "session-remote-open");
        // remote lives in the actions face of the top row (no second row)
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.y + r.h).toBeLessThanOrEqual(44.5);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
        if (row.name === "alpha") await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
      });
    }
  });
}
