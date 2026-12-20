import { test, expect } from "./fixtures";
import { MODEL_KINDS } from "../../ui/e2e/agent-model.shared";

// AP13-10: adding a session with a model (the add dialog), the three refusal texts, and the notice after an agent's removal — at 1280 / 390 / 320.
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
const NAMED = [
  { ...base, id: "claude", name: "claude", kind: "claude", defaultModelId: "sonnet", defaultModelUsable: true },
  { ...base, id: "codex", name: "codex", kind: "codex", defaultModelId: null, defaultModelUsable: null },
];
const REFUSALS: [string, string][] = [
  ["unknown_model", "そのモデルは、いま選べるモデルの一覧にありません。選び直してください"],
  ["wrong_plugin", "そのモデルは、このエージェントでは使えません。選び直してください"],
  ["unknown_agent", "そのエージェントはありません（外された可能性があります）。選び直してください"],
];

export function sessionModelCreateTests(sizes: readonly (readonly [string, { width: number; height: number }])[]) {
  test.afterEach(({ stack }) => { for (const k of ["agent_list", "create_session_error"]) stack.center.tools.delete(k); });
  for (const [label, size] of sizes) {
    const open = async (page: import("@playwright/test").Page, stack: import("./stack").Stack) => {
      await page.setViewportSize(size);
      stack.setSessions(["alpha"]);
      stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentsModel(true);
      stack.setNamedAgents(NAMED);
      stack.center.tools.set("agent_list", MODEL_KINDS);
      await page.goto("/");
      await page.getByTestId("open-add-session").click();
      const dlg = page.getByTestId("add-dialog");
      await dlg.getByTestId("add-name").fill("made1");
      await dlg.getByTestId("add-folder").fill("/work/made1");
      await dlg.getByTestId("add-named-agent").getByText("claude（Claude）").click();
      return dlg;
    };
    test(`${label}: the agent's default model is shown; a chosen one goes with createSession`, async ({ page, stack }) => {
      const dlg = await open(page, stack);
      const sel = dlg.getByTestId("add-model-select");
      await expect(sel).toBeVisible();
      await expect(sel).toHaveValue("sonnet");
      const b = await sel.boundingBox();
      expect(b!.x + b!.width).toBeLessThanOrEqual(size.width);
      await sel.selectOption("opus");
      await dlg.getByTestId("add-create").click();
      await expect(dlg).toBeHidden();
      const made = stack.mutations.filter((m) => m.name === "createSession").at(-1)!.variables;
      expect(made).toMatchObject({ name: "made1", agentId: "claude", model: "opus" });
    });
    for (const [code, text] of REFUSALS) {
      test(`${label}: a refusal (${code}) shows its own sentence, the dialog and the input stay`, async ({ page, stack }) => {
        const dlg = await open(page, stack);
        stack.center.tools.set("create_session_error", { message: `OPERATION_FAILED: raw ${code}`, agentCode: code } as never);
        await dlg.getByTestId("add-model-select").selectOption("opus");
        await dlg.getByTestId("add-create").click();
        await expect(dlg.getByTestId("add-action-error")).toHaveText(text);
        await expect(dlg.getByTestId("add-action-error")).not.toContainText("raw");
        // the reason is under the button at the dialog's end: it is brought into view
        await expect(dlg.getByTestId("add-action-error")).toBeInViewport({ ratio: 0.9 });
        await expect(dlg.getByTestId("add-name")).toHaveValue("made1");
        await expect(dlg.getByTestId("add-model-select")).toHaveValue("opus");
        await expect(dlg.getByTestId("add-create")).toBeEnabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      });
    }
  }
}

/** The center moved a session to another agent because the agent was removed: the user is told; a change the user made says nothing. */
export function agentDeletedNoticeTests(sizes: readonly (readonly [string, { width: number; height: number }])[]) {
  for (const [label, size] of sizes) {
    test(`${label}: the notice after an agent's removal (cause agent-deleted); none for the user's own change`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentsModel(true);
      stack.center.tools.set("agent_list", MODEL_KINDS);
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", agent: "claude", agentId: "a2", agentName: "work", model: "opus", modelId: "opus", modelLabel: "Opus" }]);
      await page.goto("/");
      await expect(page.getByText("alpha").first()).toBeVisible();
      // the user's own change: no notice
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", agent: "claude", agentId: "claude", agentName: "claude", model: null }]);
      await stack.pushSessionsEvent("updated", "alpha");
      await page.waitForTimeout(0);
      await expect(page.getByText("エージェントを外したので")).toHaveCount(0);
      // the center's automatic move
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", agent: "claude", agentId: "claude", agentName: "claude", model: "sonnet", modelId: "sonnet", modelLabel: "Sonnet" }]);
      await stack.pushSessionsEvent("updated", "alpha", "agent-deleted");
      await expect(page.getByText("エージェントを外したので、alpha のエージェントを claude（Sonnet）に替えました", { exact: true })).toBeVisible();
      stack.center.tools.delete("agent_list");
    });
  }
}
