import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions } from "./fixtures";
import type { Stack } from "./stack";
import { MODEL_KINDS } from "../../ui/e2e/agent-model.shared";

// W44: the session's agent in its settings dialog (setSessionAgent), the same checks as the desktop's e2e/session-agent.spec.ts.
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
/** The kinds the fake center lists; R22 swaps in the ones with model lists (codex has none) on a center that knows the model rule. */
let kinds: unknown[] = BOTH;
const ops = (stack: Stack) => stack.mutations.filter((m) => m.name === "setSessionAgent").map((m) => m.variables);

/** Lists one session (claude, the default agent unless given) on a center with named agents (null = an older center) and opens its settings. */
async function open(page: Page, stack: Stack, phone: boolean, e: Record<string, unknown> = {}, named: unknown = AGENTS) {
  stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", agent: "claude", agentId: "claude", agentName: "claude", activity: "idle", ...e }]);
  stack.center.tools.set("agent_list", kinds);
  stack.setNamedAgents(named as Record<string, unknown>[] | null);
  stack.setAgentsV2(named !== null);
  await page.goto(phone ? "/s/alpha" : "/");
  if (phone) await openPhoneActions(page);
  await (phone ? page.getByTestId("session-settings-open").first() : page.locator('[data-testid="session-settings-open"][data-name="alpha"]')).click();
  const f = page.getByTestId("settings-agent");
  await expect(f).toBeVisible();
  return f;
}

export function sessionAgentTests(phone: boolean) {
  test("session agent: the current one; the same kind sends name/agentId and the field follows", async ({ page, stack }) => {
    const f = await open(page, stack, phone);
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: claude（Claude）");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await expect(f.getByTestId("settings-agent-note")).toHaveText("session を起こし直して切り替える（会話は続く）");
    await f.getByTestId("settings-agent-save").scrollIntoViewIfNeeded();
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: work（Claude）");
    expect(ops(stack)).toEqual([{ name: "alpha", agentId: "a2", acknowledgeNewConversation: null }]);
  });

  test("session agent: a kind change asks first (acknowledgeNewConversation only then); a running session too", async ({ page, stack }) => {
    let f = await open(page, stack, phone);
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "codex（Codex）" }).click();
    // D141: a running session may change kind too (asked first; the work in progress stops)
    await expect(f.getByTestId("settings-agent-note")).toContainText("新しいエージェントで起動し直す");
    await expect(f.getByTestId("settings-agent-save")).toBeEnabled();
    // stopped, not asleep: opening (selecting) a sleeping session wakes it (useSessionBoard), which makes it running again.
    f = await open(page, stack, phone, { state: "stopped" });
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "codex（Codex）" }).click();
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-confirm")).toBeVisible();
    expect(ops(stack)).toEqual([]);
    await f.getByTestId("settings-agent-confirm-ok").click();
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: codex（Codex）");
    expect(ops(stack)).toEqual([{ name: "alpha", agentId: "codex", acknowledgeNewConversation: true }]);
  });

  test("session agent (W54): a session whose agent cannot be found shows the reason, and the agent field picks another", async ({ page, stack }) => {
    const reason = "agent「a-gone」が見つからない。session の設定で agent を選び直す";
    stack.center.tools.set("session_list", [{ name: "alpha", state: "error", lastError: `起動失敗: ${reason}`, agent: "claude", agentId: "a-gone", agentName: "a-gone", activity: "idle" }]);
    stack.center.tools.set("agent_list", BOTH);
    stack.setNamedAgents(AGENTS as Record<string, unknown>[]);
    await page.goto(phone ? "/s/alpha" : "/");
    if (!phone) await page.locator('[data-testid="side-row"][data-name="alpha"]').click();
    await expect(page.getByTestId("session-agent-missing-reason")).toHaveText(reason);
    await page.getByTestId("session-agent-missing-settings").click();
    const f = page.getByTestId("settings-agent");
    await expect(f.getByTestId("settings-agent-missing")).toContainText("今の agent が見つからない");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await f.getByTestId("settings-agent-save").scrollIntoViewIfNeeded();
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: work（Claude）");
    await expect(f.getByTestId("settings-agent-missing")).toHaveCount(0);
    expect(ops(stack)).toEqual([{ name: "alpha", agentId: "a2", acknowledgeNewConversation: null }]);
  });

  test("session agent: the center's refusal is shown; an older center turns the field off", async ({ page, stack }) => {
    stack.setAgentError("作業中は入れ替えられない（終わってから）");
    let f = await open(page, stack, phone);
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await f.getByTestId("settings-agent-save").click();
    await expect(f.getByTestId("settings-agent-error")).toContainText("作業中は入れ替えられない");
    stack.setAgentError(null);
    f = await open(page, stack, phone, { agentId: null, agentName: null }, null);
    await expect(f).toContainText("center の更新が要る");
    await expect(f.getByTestId("settings-agent-save")).toHaveCount(0);
  });
  test.afterEach(() => { kinds = BOTH; });
  test("session agent (R22): a kind change brings the model field back to the default; agent then model; running: no 'only saves'", async ({ page, stack }) => {
    kinds = MODEL_KINDS;
    stack.setAgentsModel(true);
    stack.setAgents112(true);
    let f = await open(page, stack, phone);
    const model = page.getByTestId("settings-model");
    await expect(model.getByTestId("settings-model-when")).toBeVisible();
    await expect(model.getByTestId("settings-model-stopped-note")).toHaveCount(0);
    f = await open(page, stack, phone, { state: "stopped", model: "opus", effectiveModel: "opus" });
    await expect(model.getByTestId("settings-model-current")).toContainText("Opus");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "codex（Codex）" }).click();
    await f.getByTestId("settings-agent-save").scrollIntoViewIfNeeded();
    await f.getByTestId("settings-agent-save").click();
    await f.getByTestId("settings-agent-confirm-ok").click();
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: codex（Codex）");
    await expect(model.getByTestId("settings-model-current")).toContainText("既定");
    await expect(model.getByTestId("settings-model-current")).not.toContainText("Opus");
    // the help names the new agent only (not the old one's name)
    await expect(model).toContainText("Codex のモデルを");
    await expect(model).not.toContainText("Claude のモデルを");
    // codex has no model list (the catalog is unavailable): nothing is chosen, so the field stays on the default
    await expect(model.getByTestId("settings-model-input-unavailable")).toContainText("選べません");
    await expect(model.getByTestId("settings-model-input-select")).toHaveCount(0);
    await expect(model.getByTestId("settings-model-save")).toBeDisabled();
    await expect(model.getByTestId("settings-model-default")).toBeDisabled();
  });

  test("session agent: the picked agent's extra instructions are saved per agent (the other agent's text stays)", async ({ page, stack }) => {
    let f = await open(page, stack, phone);
    let area = f.getByTestId("settings-agent-instructions");
    await expect(area).toHaveValue("");
    await expect(f.getByTestId("settings-agent-instructions-save")).toBeDisabled();
    await area.fill("claude の文");
    await f.getByTestId("settings-agent-instructions-save").click();
    await expect(f.getByTestId("settings-agent-instructions-done")).toContainText("claude の追加指示を保存した");
    // another agent picked in the list box: its own text (none yet), with the note that it is not the current agent's
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await expect(area).toHaveValue("");
    await expect(f.getByTestId("settings-agent-instructions-other")).toBeVisible();
    await area.fill("work の文");
    await f.getByTestId("settings-agent-instructions-save").click();
    await expect(f.getByTestId("settings-agent-instructions-done")).toContainText("work の追加指示を保存した");
    // saving the text does not switch the agent
    await expect(f.getByTestId("settings-agent-current")).toHaveText("今: claude（Claude）");
    expect(ops(stack)).toEqual([]);
    // opened again: each agent's text is as saved
    f = await open(page, stack, phone);
    area = f.getByTestId("settings-agent-instructions");
    await expect(area).toHaveValue("claude の文");
    await f.getByTestId("settings-agent-pick").click();
    await f.page().getByRole("option", { name: "work（Claude）" }).click();
    await expect(area).toHaveValue("work の文");
    // a blank text removes that agent's text only
    await area.fill("");
    await f.getByTestId("settings-agent-instructions-save").click();
    await expect(f.getByTestId("settings-agent-instructions-done")).toContainText("work の追加指示を消した");
    f = await open(page, stack, phone);
    await expect(f.getByTestId("settings-agent-instructions")).toHaveValue("claude の文");
  });
}
