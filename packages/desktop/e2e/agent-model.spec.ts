import type { Page } from "@playwright/test";

import { agentModelTests, type ModelEnv, MODEL_AGENTS, MODEL_KINDS } from "../../ui/e2e/agent-model.shared";
import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

// The expectations are shared with the web (packages/ui/e2e/agent-model.shared.ts); this file is the desktop's mock side.
type M = { center: { enabled: boolean }; namedAgents: Record<string, unknown>[] | null; namedAgentOps: { op: string; vars: Record<string, unknown> }[]; centerAgents: Record<string, unknown>[]; agentsV2: boolean; agents112: boolean; agentsModel: boolean; agentOpDelayMs: number; failNextAgentOp: string | null; failAgentCode: string | null };
const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const OPS = { create: "CreateNamedAgent", update: "UpdateNamedAgent", setDefault: "SetDefaultAgent" };

test.use({ seed: boardSeed });

const env = (page: Page): ModelEnv => ({
    page,
    async open(model) {
      await page.goto("/");
      await mock(page, (m, a) => { m.center.enabled = true; m.agentsV2 = true; m.agents112 = true; m.agentsModel = a.model; m.centerAgents = a.kinds; m.namedAgents = structuredClone(a.rows); }, { model, kinds: MODEL_KINDS, rows: MODEL_AGENTS } as never);
      await page.getByTestId("open-center").click();
      await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
      const sec = page.getByTestId("named-agents");
      await expect(sec.getByTestId("named-agent-list")).toBeVisible();
      return sec;
    },
    setFail: (message, code) => mock(page, (m, a) => { m.failNextAgentOp = a.message; m.failAgentCode = a.code; }, { message, code } as never),
    setDelay: (ms) => mock(page, (m, a) => { m.agentOpDelayMs = a; }, ms as never),
    ops: async (kind) => (await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.namedAgentOps)).filter((o) => o.op === OPS[kind]).map((o) => o.vars),
});

agentModelTests((title, fn) => test(title, ({ page }) => fn(env(page))), expect, (name) => `node_modules/.cache/bantou-e2e/shots/${name}.png`);
