import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerAgents: Record<string, unknown>[];
  centerWithoutAgents: boolean;
  createRequests: { agent: unknown; documentHasAgent: boolean }[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  calls: { cmd: string }[];
};

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const CODEX_CAPS = { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" };
const NOT_INSTALLED = "この center の host に codex が入っていません";

/** The center can run codex. */
const codexAvailable = (page: Page) =>
  withMock(page, (m, caps) => {
    m.centerAgents.push({ id: "codex", label: "Codex", available: true, reason: null, capabilities: caps });
  }, CODEX_CAPS);

/** The center knows codex but its host has none. */
const codexMissing = (page: Page, reason: string) =>
  withMock(page, (m, r) => {
    m.centerAgents.push({ id: "codex", label: "Codex", available: false, reason: r, capabilities: null });
  }, reason);

/** A session made earlier, as the center lists it. */
const putSession = (page: Page, e: Record<string, unknown>) =>
  withMock(page, (m, x) => {
    m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x });
    m.centerSessionsChanged("changed", x.name as string);
  }, e);

const addDialog = async (page: Page) => {
  await page.goto("/");
  await page.getByTestId("open-add-session").click();
  return page.getByTestId("add-dialog");
};

test.describe("agents: add dialog (5.1)", () => {
  test.use({ seed: boardSeed });

  test("a center with claude only: no picker, and the request has no agent argument", async ({ page }) => {
    const dlg = await addDialog(page);
    await expect(dlg.getByTestId("add-name")).toBeVisible();
    await expect(dlg.getByTestId("add-agent")).toHaveCount(0);
    await dlg.getByTestId("add-name").fill("plain-1");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    expect(await withMock(page, (m) => m.createRequests)).toEqual([{ documentHasAgent: false }]);
  });

  test("an older center (no agents query): the dialog stays as it was and a session is created as before", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.centerWithoutAgents = true;
    });
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await expect(dlg.getByTestId("add-name")).toBeVisible();
    await expect(dlg.getByTestId("add-agent")).toHaveCount(0);
    await dlg.getByTestId("add-name").fill("old-1");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    await pickSession(page, "old-1");
    expect(await withMock(page, (m) => m.createRequests)).toEqual([{ documentHasAgent: false }]);
  });

  test("codex available: pick it, the request carries agent; claude picked: it does not", async ({ page }) => {
    await page.goto("/");
    await codexAvailable(page);
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    const picker = dlg.getByTestId("add-agent");
    await expect(picker).toBeVisible();
    // claude is the default
    await expect(picker.getByRole("radio", { name: "Claude" })).toBeChecked();
    await picker.getByText("Codex", { exact: true }).click();
    await expect(picker.getByRole("radio", { name: "Codex" })).toBeChecked();
    await dlg.getByTestId("add-name").fill("cx-1");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    await pickSession(page, "cx-1");
    await expect(sideRow(page, "cx-1").getByTestId("agent-mark")).toHaveCount(0);
    await expect(sideRow(page, "cx-1")).not.toContainText("Codex");
    // claude picked again: no agent argument
    await page.getByTestId("open-add-session").click();
    await dlg.getByTestId("add-name").fill("cl-1");
    await dlg.getByTestId("add-agent").getByText("Claude", { exact: true }).click();
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    expect(await withMock(page, (m) => m.createRequests)).toEqual([{ agent: "codex", documentHasAgent: true }, { documentHasAgent: false }]);
    await expect(sideRow(page, "cl-1").getByTestId("agent-mark")).toHaveCount(0);
  });

  test("codex not installed: shown with the center's reason, cannot be picked", async ({ page }) => {
    await page.goto("/");
    await codexMissing(page, NOT_INSTALLED);
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    const picker = dlg.getByTestId("add-agent");
    await expect(picker).toContainText("Codex");
    await expect(picker).toContainText(NOT_INSTALLED);
    await expect(picker.getByRole("radio", { name: /Codex/ })).toBeDisabled();
    await expect(picker.getByRole("radio", { name: /Claude/ })).toBeChecked();
    await page.screenshot({ path: resolve(SHOT_DIR, "agent-add-missing.png"), fullPage: true });
    await dlg.getByTestId("add-name").fill("still-claude");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    expect(await withMock(page, (m) => m.createRequests)).toEqual([{ documentHasAgent: false }]);
  });

  test("picking codex: the output style is marked as unavailable and the instructions note is shown", async ({ page }) => {
    await page.goto("/");
    await codexAvailable(page);
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await expect(dlg.getByTestId("output-style-unavailable")).toHaveCount(0);
    await dlg.getByTestId("add-agent").getByText("Codex", { exact: true }).click();
    await expect(dlg.getByTestId("output-style-unavailable")).toHaveText("Codex では使えません");
    await expect(dlg.getByTestId("add-output-style")).toBeDisabled();
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveText("変えた内容は、次の新しい会話から効きます");
    await page.screenshot({ path: resolve(SHOT_DIR, "agent-add-pick.png"), fullPage: true });
  });
});

test.describe("agents: list and terminal (5.2)", () => {
  test.use({ seed: boardSeed });

  test("0.1.112: no agent name in the list or the header (the icon's title keeps it for a screen reader)", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "cx-a", agent: "codex", capabilities: CODEX_CAPS });
    await expect(sideRow(page, "cx-a").getByTestId("agent-mark")).toHaveCount(0);
    await expect(sideRow(page, "cx-a")).not.toContainText("Codex");
    await expect(sideRow(page, "cx-a").getByTestId("side-agent-icon")).toHaveAttribute("title", /^エージェント: Codex/);
    await expect(sideRow(page, "careery").getByTestId("agent-mark")).toHaveCount(0);
    await pickSession(page, "cx-a");
    await expect(page.getByTestId("session-bar").getByTestId("session-model-agent")).toHaveCount(0);
    await expect(page.getByTestId("session-bar")).not.toContainText("Codex");
    await pickSession(page, "careery");
    await expect(page.getByTestId("session-bar").getByTestId("session-model-mark")).toHaveAttribute("data-agent", "claude");
    await page.screenshot({ path: resolve(SHOT_DIR, "agent-list.png"), fullPage: true });
  });

  test("an agent that cannot count background runs: the tooltip says so, no 0 is shown", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "cx-b", agent: "codex", capabilities: CODEX_CAPS, activity: "working", background: { subagents: 0, tasks: 0 } });
    await expect(sideRow(page, "cx-b").getByTestId("side-agent-icon")).toHaveAttribute("title", /裏の作業の数は分かりません/);
    await expect(sideRow(page, "cx-b").getByTestId("session-progress")).toHaveAttribute("aria-label", /裏の作業の数は分かりません/);
    await expect(sideRow(page, "cx-b")).not.toContainText("background の実行 0");
  });
});

test.describe("agents: a session this center cannot run (5.2 / 3)", () => {
  test.use({ seed: boardSeed });

  test("the list says it cannot be used and why; opening it shows the reason instead of a terminal; sleep is refused", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "cx-x", agent: "codex", capabilities: null, lastError: NOT_INSTALLED, state: "error", sleeping: true });
    const row = sideRow(page, "cx-x");
    await expect(row.getByTestId("side-unusable")).toHaveText("使えない");
    await expect(row.getByTestId("side-unusable")).toHaveAttribute("title", NOT_INSTALLED);
    await expect(row.getByTestId("agent-mark")).toHaveCount(0);
    const wakes = () => withMock(page, (m) => m.calls.filter((c) => c.cmd === "session_wake").length);
    await row.click();
    await expect(page.getByTestId("session-unusable")).toBeVisible();
    await expect(page.getByTestId("session-unusable-reason")).toHaveText(NOT_INSTALLED);
    await expect(page.getByTestId("conversation-session")).toHaveCount(0);
    // not woken, and the sleep button cannot be pressed (its title is the reason)
    expect(await wakes()).toBe(0);
    await page.locator('[data-testid="session-row-menu"][data-name="cx-x"]').click();
    const sleep = page.getByRole("menuitem", { name: /スリープさせる/ });
    await expect(sleep).toBeDisabled();
    await expect(sleep).toContainText(new RegExp(NOT_INSTALLED));
    await page.keyboard.press("Escape");
    // a claude session still opens a conversation
    await pickSession(page, "careery");
    await expect(page.getByTestId("conversation-session")).toBeVisible();
    await expect(page.getByTestId("session-unusable")).toHaveCount(0);
  });
});

test.describe("agents: settings (5.3)", () => {
  test.use({ seed: boardSeed });

  test("a codex session: output style is marked unavailable and disabled, the instructions note says it works from the next conversation", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "cx-s", agent: "codex", capabilities: CODEX_CAPS });
    await page.locator('[data-testid=session-settings-open][data-name="cx-s"]').click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("output-style-unavailable")).toHaveText("Codex では使えません");
    await expect(dlg.getByTestId("settings-output-style")).toBeDisabled();
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveText("変えた内容は、次の新しい会話から効きます");
    await page.screenshot({ path: resolve(SHOT_DIR, "agent-settings.png"), fullPage: true });
  });

  test("a claude session: no such marks", async ({ page }) => {
    await page.goto("/");
    await page.locator('[data-testid=session-settings-open][data-name="careery"]').click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-output-style")).toBeEnabled();
    await expect(dlg.getByTestId("output-style-unavailable")).toHaveCount(0);
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveCount(0);
  });

  test("the center-wide settings: short notes only when the center has another agent", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-center").click();
    await page.getByRole("tab", { name: "共通の設定" }).click();
    await expect(page.getByTestId("center-common-instructions")).toBeVisible();
    await expect(page.getByTestId("common-output-style-agent-note")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await codexAvailable(page);
    await page.getByTestId("open-center").click();
    await page.getByRole("tab", { name: "共通の設定" }).click();
    await expect(page.getByTestId("common-output-style-agent-note")).toHaveText("Codex の session では使えません");
    await expect(page.getByTestId("common-instructions-agent-note")).toHaveText("Codex の session は、変えた内容が次の新しい会話から効きます");
  });
});
