import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// 0.1.112: the agent's colour on the session icons (list and header), no agent name written, the new-session default.
// The desktop's e2e/agent-color.spec.ts is the same set of checks.
const HEX = { indigo: "#6366f1", rose: "#fb7185", sky: "#38bdf8", lime: "#a3e635", grey: "#64748b" };
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", color: "indigo", isNewSessionDefault: true },
  { ...base, id: "codex", name: "codex", kind: "codex", color: "sky", isNewSessionDefault: false },
  { ...base, id: "a2", name: "work", kind: "claude", color: "rose", isNewSessionDefault: false, path: "/opt/claude" },
];
const CLAUDE_CAPS = { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" };
const CODEX_CAPS = { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" };
const BOTH = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: CLAUDE_CAPS },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: CODEX_CAPS },
];
const SESSIONS = [
  { name: "sa", state: "connected", agent: "claude", agentId: "claude", agentName: "claude", capabilities: CLAUDE_CAPS, model: null },
  { name: "sb", state: "connected", agent: "codex", agentId: "codex", agentName: "codex", capabilities: CODEX_CAPS, model: "gpt-5" },
  { name: "sc", state: "connected", agent: "claude", agentId: "a2", agentName: "work", capabilities: CLAUDE_CAPS, model: null },
  { name: "sd", state: "connected", agent: "claude", agentId: "a-gone", agentName: "a-gone", capabilities: CLAUDE_CAPS, model: null },
];
const ops = (stack: Stack, name: string) => stack.mutations.filter((m) => m.name === name);

function setup(stack: Stack, v112 = true, agents: Record<string, unknown>[] = AGENTS) {
  stack.center.tools.set("session_list", SESSIONS);
  stack.center.tools.set("agent_list", BOTH);
  stack.setAgentsV2(true);
  stack.setAgents112(v112);
  stack.setNamedAgents(v112 ? agents : agents.map(({ color: _c, isNewSessionDefault: _d, ...a }) => a));
  stack.setAgentLoginSupported(true);
}
const iconOf = (page: Page, name: string) => page.locator(`[data-testid="side-row"][data-name="${name}"]`).getByTestId("side-agent-icon");

async function openAgentsTab(page: Page) {
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

export function agentColorTests(phone: boolean) {
  test.afterEach(({ stack }) => void stack.center.tools.delete("agent_list"));

  test("agent colour: the list icons take the agents' colours (a removed agent: grey), no agent name is written", async ({ page, stack }) => {
    setup(stack);
    await page.goto("/");
    await expect(iconOf(page, "sc")).toHaveAttribute("data-agent-color", HEX.rose);
    await expect(iconOf(page, "sa")).toHaveAttribute("data-agent-color", HEX.indigo);
    await expect(iconOf(page, "sb")).toHaveAttribute("data-agent-color", HEX.sky);
    await expect(iconOf(page, "sd")).toHaveAttribute("data-agent-color", HEX.grey);
    for (const n of ["sa", "sb", "sc"]) {
      const row = page.locator(`[data-testid="side-row"][data-name="${n}"]`);
      await expect(row.getByTestId("agent-mark")).toHaveCount(0);
      await expect(row).not.toContainText(/claude|codex|work/i);
    }
    await expect(iconOf(page, "sb")).toHaveAttribute("title", /^エージェント: Codex/);
  });

  test("agent colour: the header's icon takes it, the header has the model and no agent name", async ({ page, stack }) => {
    setup(stack);
    await page.goto("/s/sc");
    const bar = page.getByTestId("session-bar");
    await expect(bar.getByTestId("session-bar-icon")).toHaveAttribute("data-agent-color", HEX.rose);
    await expect(bar.getByTestId("session-model-mark")).toContainText("既定");
    await expect(bar).not.toContainText(/Claude|work/);
    await page.goto("/s/sb");
    await expect(page.getByTestId("session-bar").getByTestId("session-bar-icon")).toHaveAttribute("data-agent-color", HEX.sky);
    await expect(page.getByTestId("session-bar")).not.toContainText("Codex");
    await expect(page.getByTestId("session-bar").getByTestId("session-model-name")).toHaveText("gpt-5");
  });

  test("agent colour: chosen in the settings (8 colours): the row and the icons change, update sends the name", async ({ page, stack }) => {
    setup(stack);
    await page.goto("/");
    const sec = await openAgentsTab(page);
    const row = sec.getByTestId("named-agent-row-work");
    await expect(row.getByTestId("named-agent-row-color")).toHaveAttribute("data-color", "rose");
    await row.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    const picker = row.getByTestId("named-agent-edit-color");
    await expect(picker.getByRole("radio")).toHaveCount(8);
    // every choice is a 44px target and says its colour in words
    for (const b of await picker.getByRole("radio").all()) {
      const box = (await b.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(43.5);
      expect(box.height).toBeGreaterThanOrEqual(43.5);
      await expect(b).toHaveAttribute("aria-label", /.+/);
    }
    await picker.getByTestId("agent-color-lime").click();
    await row.getByTestId("named-agent-edit-save").click();
    await expect(row.getByTestId("named-agent-row-color")).toHaveAttribute("data-color", "lime");
    expect(ops(stack, "updateNamedAgent").at(-1)!.variables).toEqual({ id: "a2", name: null, path: null, clearPath: null, color: "lime" });
    await page.keyboard.press("Escape");
    await expect(iconOf(page, "sc")).toHaveAttribute("data-agent-color", HEX.lime, { timeout: 20_000 });
  });

  test("new-session default: chosen in the settings; the add dialog starts with it and creates it as it is; none leaves the choice to the user", async ({ page, stack }) => {
    setup(stack);
    await page.goto("/");
    const sec = await openAgentsTab(page);
    await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-default")).toHaveText("新しい session の既定");
    await expect(sec).not.toContainText("メイン");
    await sec.getByTestId("named-agents-default-select").selectOption("a2");
    await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-default")).toBeVisible();
    await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(1);
    expect(ops(stack, "setDefaultAgent").at(-1)!.variables).toEqual({ agentId: "a2" });
    await page.keyboard.press("Escape");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await expect(dlg.getByTestId("add-named-agent").getByRole("radio", { name: /work/ })).toBeChecked();
    await dlg.getByTestId("add-name").fill("made-default");
    await dlg.getByTestId("add-folder").fill("/work/made-default");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    expect(ops(stack, "createSession").at(-1)!.variables.agentId).toBe("a2");
    // none
    const sec2 = await openAgentsTab(page);
    await sec2.getByTestId("named-agents-default-select").selectOption("");
    await expect(sec2.getByTestId("named-agent-row-default")).toHaveCount(0);
    expect(ops(stack, "setDefaultAgent").at(-1)!.variables).toEqual({ agentId: null });
    await page.keyboard.press("Escape");
    await page.getByTestId("open-add-session").click();
    await expect(dlg.getByTestId("add-agent-block")).toHaveText("エージェントを選ぶと作成できる");
  });

  test("agent colour: a 0.1.111 center (no colour, no default): icons stay purple, no colour or default choice", async ({ page, stack }) => {
    setup(stack, false);
    await page.goto("/");
    await expect(iconOf(page, "sc")).toHaveAttribute("data-agent-color", HEX.indigo);
    await expect(iconOf(page, "sb")).toHaveAttribute("data-agent-color", HEX.indigo);
    const sec = await openAgentsTab(page);
    await expect(sec.getByTestId("named-agents-default-select")).toHaveCount(0);
    await expect(sec.getByTestId("named-agent-row-color")).toHaveCount(0);
    await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await expect(sec.getByTestId("named-agent-edit-color")).toHaveCount(0);
    void phone;
  });
}
