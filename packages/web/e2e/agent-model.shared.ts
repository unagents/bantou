import type { Page } from "@playwright/test";
import { agentModelTests, type ModelEnv, MODEL_AGENTS, MODEL_KINDS } from "../../ui/e2e/agent-model.shared";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// The default-model choice (#12). The expectations are the desktop's too (packages/ui/e2e/agent-model.shared.ts); this is the fake center's side.
const NAMES = { create: "createNamedAgent", update: "updateNamedAgent", setDefault: "setDefaultAgent" };

export function agentModelWebTests() {
  test.afterEach(({ stack }) => void stack.center.tools.delete("agent_list"));
  const env = (page: Page, stack: Stack): ModelEnv => ({
      page,
      async open(model) {
        stack.center.tools.set("agent_list", MODEL_KINDS);
        stack.setAgentsV2(true);
        stack.setAgents112(true);
        stack.setAgentsModel(model);
        stack.setNamedAgents(model ? MODEL_AGENTS : MODEL_AGENTS.map(({ defaultModelId: _a, defaultModelUsable: _b, ...r }) => r));
        stack.setAgentLoginSupported(true);
        await page.goto("/");
        await page.getByTestId("open-center").click();
        await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
        const sec = page.getByTestId("named-agents");
        await expect(sec.getByTestId("named-agent-list")).toBeVisible();
        return sec;
      },
      setFail: async (message, agentCode) => stack.setAgentOp({ failNext: message, agentCode }),
      setDelay: async (ms) => stack.setAgentOp({ delayMs: ms }),
      ops: async (kind) => stack.mutations.filter((m) => m.name === NAMES[kind]).map((m) => m.variables),
  });
  agentModelTests((title, fn) => test(title, ({ page, stack }) => fn(env(page, stack))), expect, (name) => `test-results/${name}-${test.info().project.name}.png`);
}
