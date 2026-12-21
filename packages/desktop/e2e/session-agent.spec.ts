// W44: the session's agent in its settings dialog (setSessionAgent). docs/design/named-agents.md 6.
import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  centerAgents: Record<string, unknown>[];
  namedAgents: Record<string, unknown>[] | null;
  agentsV2: boolean;
  setAgentRequests: { name: unknown; agentId: unknown; acknowledgeNewConversation: unknown }[];
  setAgentError: string | null;
};

const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", isDefault: false },
  { ...base, id: "codex", name: "codex", kind: "codex", isDefault: false },
  { ...base, id: "a2", name: "work", kind: "claude", isDefault: false, path: "/opt/claude" },
];
const BOTH = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } },
];

/** Puts a session (claude, default agent unless given) on a center with named agents (null = an older center). */
async function setup(page: Page, e: Record<string, unknown>, named: unknown = AGENTS) {
  await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
  await withMock(page, (m, a) => {
    m.centerAgents = a.both as Record<string, unknown>[];
    m.agentsV2 = a.named !== null;
    m.namedAgents = a.named as Record<string, unknown>[] | null;
    m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", activity: "idle", agent: "claude", agentId: "claude", agentName: "claude", model: null, capabilities: (a.both as { id: string; capabilities: unknown }[]).find((k) => k.id === ((a.e.agent as string | undefined) ?? "claude"))?.capabilities, ...a.e });
    m.centerSessionsChanged("changed", a.e.name as string);
  }, { e, named, both: BOTH });
}
const openSettings = async (page: Page, name: string) => {
  await page.locator(`[data-testid=session-settings-open][data-name="${name}"]`).click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-agent")).toBeVisible();
  return dlg.getByTestId("settings-agent");
};

test.describe("session agent (W44)", () => {
  test.use({ seed: boardSeed });

  test("(a)(b) the current agent; the same kind sends name/agentId (no acknowledgement), says the session restarts, and the header follows", async ({ page }) => {
    await setup(page, { name: "s1" });
    await pickSession(page, "s1");
    const f = await openSettings(page, "s1");
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: claude（Claude）");
    await expect(f.getByTestId("settings-agent-save")).toBeDisabled();
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await expect(f.getByTestId("settings-agent-note")).toHaveText("session を起こし直して切り替える（会話は続く）");
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-done")).toContainText("work にして起こし直した");
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: work（Claude）");
    expect(await withMock(page, (m) => m.setAgentRequests)).toEqual([{ name: "s1", agentId: "a2", acknowledgeNewConversation: null }]);
    await page.keyboard.press("Escape");
    // 0.1.112: no agent name in the header; the icon's title keeps it
    await expect(page.getByTestId("session-main").getByTestId("session-model-agent")).toHaveCount(0);
    await expect(page.getByTestId("session-main").getByTestId("session-bar-icon")).toHaveAttribute("title", /work/);
  });

  test("(W54) a session whose agent cannot be found shows the reason where it opens, and the agent field picks another", async ({ page }) => {
    const reason = "agent「a-gone」が見つからない。session の設定で agent を選び直す";
    await setup(page, { name: "s9", state: "error", pid: null, lastError: `起動失敗: ${reason}`, agentId: "a-gone", agentName: "a-gone" });
    await pickSession(page, "s9");
    await expect(page.getByTestId("session-agent-missing-reason")).toHaveText(reason);
    await page.getByTestId("session-agent-missing-settings").click();
    const f = page.getByTestId("settings-dialog").getByTestId("settings-agent");
    await expect(f.getByTestId("settings-agent-missing")).toContainText("今の agent が見つからない");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: work（Claude）");
    await expect(f.getByTestId("settings-agent-missing")).toHaveCount(0);
    expect(await withMock(page, (m) => m.setAgentRequests)).toEqual([{ name: "s9", agentId: "a2", acknowledgeNewConversation: null }]);
  });

  test("(STOP-UI1d) a terminal-view session whose agent is missing still has 止める in the session bar; stopped, 起こす", async ({ page }) => {
    await setup(page, { name: "t1", view: "terminal", state: "error", pid: 1, lastError: "起動失敗: agent「a-gone」が見つからない。session の設定で agent を選び直す", agentId: "a-gone", agentName: "a-gone" });
    await pickSession(page, "t1");
    await expect(page.getByTestId("session-agent-missing")).toBeVisible();
    const bar = page.getByTestId("session-main").getByTestId("session-bar");
    await expect(bar.getByTestId("session-bar-stop")).toBeEnabled();
    await withMock(page, (m) => {
      Object.assign(m.centerSessions.find((x) => x.name === "t1")!, { agentId: "claude", agentName: "claude", state: "stopped", pid: null });
      m.centerSessionsChanged("updated", "t1");
    });
    await expect(bar.getByTestId("session-bar-wake")).toBeVisible();
    await expect(bar.getByTestId("session-bar-stop")).toHaveCount(0);
  });

  test("(STOP-UI1e) a terminal-view session whose model is refused still has 止める in the session bar; stopped, 起こす", async ({ page }) => {
    await setup(page, { name: "t2", view: "terminal", state: "error", pid: 1, lastError: "起動失敗: モデルが使えない。session の設定でモデルを選び直す" });
    await pickSession(page, "t2");
    await expect(page.getByTestId("session-model-refused")).toBeVisible();
    const bar = page.getByTestId("session-main").getByTestId("session-bar");
    await expect(bar.getByTestId("session-bar-stop")).toBeEnabled();
    await withMock(page, (m) => {
      Object.assign(m.centerSessions.find((x) => x.name === "t2")!, { state: "stopped", pid: null, lastError: null });
      m.centerSessionsChanged("updated", "t2");
    });
    await expect(bar.getByTestId("session-bar-wake")).toBeVisible();
    await expect(bar.getByTestId("session-bar-stop")).toHaveCount(0);
  });

  test("(c) a kind change asks first; acknowledgeNewConversation is true only after the confirmation", async ({ page }) => {
    await setup(page, { name: "s2", state: "stopped", sleeping: true, pid: null });
    const f = await openSettings(page, "s2");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "codex（Codex）" }).click();
    await expect(f.getByTestId("settings-agent-note")).toContainText("会話は引き継がれない");
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-confirm")).toBeVisible();
    expect(await withMock(page, (m) => m.setAgentRequests)).toEqual([]);
    await f.getByTestId("settings-agent-confirm-cancel").click();
    expect(await withMock(page, (m) => m.setAgentRequests)).toEqual([]);
    await f.getByTestId("settings-agent-save").click();
    await f.getByTestId("settings-agent-confirm-ok").click();
    await expect(f.getByTestId("settings-agent-done")).toContainText("起こしていない");
    expect(await withMock(page, (m) => m.setAgentRequests)).toEqual([{ name: "s2", agentId: "codex", acknowledgeNewConversation: true }]);
  });

  test("(d) a running session may change kind: the note, and save is on (D141)", async ({ page }) => {
    await setup(page, { name: "s3" });
    const f = await openSettings(page, "s3");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "codex（Codex）" }).click();
    await expect(f.getByTestId("settings-agent-note")).toContainText("新しいエージェントで起動し直す");
    await expect(f.getByTestId("settings-agent-save")).toBeEnabled();
  });

  test("(e) the center's refusal is shown at the field", async ({ page }) => {
    await setup(page, { name: "s4" });
    await withMock(page, (m) => void (m.setAgentError = "作業中は入れ替えられない（turn・subagent・background が動いている。終わってから）"));
    const f = await openSettings(page, "s4");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-error")).toContainText("作業中は入れ替えられない");
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: claude（Claude）");
  });

  test("(f) an older center (no namedAgents / agentId): the field is off with the reason", async ({ page }) => {
    await setup(page, { name: "s5", agentId: undefined, agentName: undefined }, null);
    const f = await openSettings(page, "s5");
    await expect(f).toContainText("center の更新が要る");
    await expect(f.getByTestId("settings-agent-save")).toHaveCount(0);
  });

  test("R22: a kind change brings the model field (and its 今:) back to the default; agent then model in a row", async ({ page }) => {
    await setup(page, { name: "r22", state: "stopped", sleeping: true, pid: null, model: "opus" });
    const f = await openSettings(page, "r22");
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-model-current")).toContainText("opus");
    await expect(dlg.getByTestId("settings-model-input-select")).toHaveValue("opus");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "codex（Codex）" }).click();
    await expect(f.getByTestId("settings-agent-note")).toContainText("model の設定も既定に戻る");
    await f.getByTestId("settings-agent-save").click();
    await f.getByTestId("settings-agent-confirm-ok").click();
    await expect(f.getByTestId("settings-agent-done")).toContainText("model の設定は既定に戻った");
    await expect(dlg.getByTestId("settings-model-current")).toContainText("既定");
    await expect(dlg.getByTestId("settings-model-current")).not.toContainText("opus");
    await expect(dlg.getByTestId("settings-model-input-select")).toHaveValue("");
    await dlg.getByTestId("settings-model-input-select").selectOption("gpt-5");
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-current")).toContainText("gpt-5");
    await expect(dlg.getByTestId("settings-model-input-select")).toHaveValue("gpt-5");
  });

  test("R22: a running session does not say it only saves", async ({ page }) => {
    await setup(page, { name: "r22b" });
    await openSettings(page, "r22b");
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-model-when")).toBeVisible();
    await expect(dlg.getByTestId("settings-model-stopped-note")).toHaveCount(0);
  });

  test.describe("(g) phone width", () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test("the field is reachable and saves", async ({ page }) => {
      await setup(page, { name: "s6" });
      await pickSession(page, "s6");
      const btn = page.locator('[data-testid=session-settings-open][data-name="s6"]');
      if (!(await btn.isVisible())) test.skip(true, "the settings button is not on the phone layout of the desktop");
      const f = await openSettings(page, "s6");
      await f.getByTestId("settings-agent-pick").click();
      await f.page().getByRole("option", { name: "work（Claude）" }).click();
      await f.getByTestId("settings-agent-save").scrollIntoViewIfNeeded();
      await f.getByTestId("settings-agent-save").click();
      await expect(f.getByTestId("settings-agent-current")).toHaveText("今: work（Claude）");
    });
  });
});
