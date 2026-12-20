import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type M = { center: { enabled: boolean }; namedAgents: Record<string, unknown>[] | null; namedAgentOps: { op: string; vars: Record<string, unknown> }[]; centerAgents: Record<string, unknown>[]; agentsV2: boolean; agents112: boolean; agentsModel: boolean; agentOpDelayMs: number; failNextAgentOp: string | null; failAgentCode: string | null };
const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const ops = (page: Page) => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.namedAgentOps);

const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, color: "indigo" };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", loginHome: "TERMINAL", isNewSessionDefault: true, defaultModelId: "opus", defaultModelUsable: true },
  { ...base, id: "a2", name: "work", kind: "claude", color: "sky", isNewSessionDefault: false, defaultModelId: "gone", defaultModelUsable: false },
  { ...base, id: "a3", name: "codex", kind: "codex", isNewSessionDefault: false, defaultModelId: null, defaultModelUsable: null },
];
const KINDS = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" }, models: [{ id: "sonnet", label: "Sonnet" }, { id: "opus", label: "Opus" }], recommendedModelId: "sonnet", catalogAvailable: true, catalogReason: null },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" }, models: [], recommendedModelId: null, catalogAvailable: false, catalogReason: "モデルの一覧を取れない" },
];

test.use({ seed: boardSeed });

async function open(page: Page, model = true) {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.agentsV2 = true; m.agents112 = true; m.agentsModel = a.model; m.centerAgents = a.kinds; m.namedAgents = structuredClone(a.rows); }, { model, kinds: KINDS, rows: AGENTS } as never);
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

test("add: no model chosen at first, 追加 is off until one is chosen; the recommended one is marked", async ({ page }) => {
  const sec = await open(page);
  await sec.getByTestId("named-agent-add").click();
  await page.getByTestId("wizard-next").click();
  const sel = page.getByTestId("wizard-model-select");
  await expect(sel).toHaveValue("");
  await expect(page.getByTestId("wizard-save")).toBeDisabled();
  await expect(page.getByTestId("wizard-model-needed")).toBeVisible();
  await expect(sel.locator("option", { hasText: "Sonnet（推奨）" })).toHaveCount(1);
  await page.getByTestId("wizard-name").fill("fresh");
  await sel.selectOption("opus");
  await expect(page.getByTestId("wizard-save")).toBeEnabled();
  await page.screenshot({ path: "node_modules/.cache/bantou-e2e/shots/agent-model-add.png" });
  await page.getByTestId("wizard-save").dblclick();
  await expect(page.getByTestId("add-agent-wizard")).toHaveAttribute("data-step", "login");
  const creates = (await ops(page)).filter((o) => o.op === "CreateNamedAgent");
  expect(creates).toHaveLength(1);
  expect(creates[0]!.vars.defaultModelId).toBe("opus");
});

test("add: a kind without a list cannot be chosen and says why", async ({ page }) => {
  const sec = await open(page);
  await sec.getByTestId("named-agent-add").click();
  await page.getByTestId("wizard-kind-codex").click();
  await page.getByTestId("wizard-next").click();
  await expect(page.getByTestId("wizard-model-unavailable")).toContainText("モデルの一覧を取れない");
  await expect(page.getByTestId("wizard-save")).toBeDisabled();
});

test("add: a refusal comes back with a short Japanese text and nothing is lost", async ({ page }) => {
  const sec = await open(page);
  await sec.getByTestId("named-agent-add").click();
  await page.getByTestId("wizard-next").click();
  await page.getByTestId("wizard-name").fill("fresh");
  await page.getByTestId("wizard-model-select").selectOption("opus");
  await mock(page, (m) => { m.failNextAgentOp = "x"; m.failAgentCode = "unknown_model"; });
  await page.getByTestId("wizard-save").click();
  await expect(page.getByTestId("wizard-error")).toHaveText("そのモデルは選べません。選び直してください");
  await expect(page.getByTestId("wizard-save")).toBeEnabled();
});

test("edit: a model not in the list / undecided says so; saving only the name sends no model; picking sends it", async ({ page }) => {
  const sec = await open(page);
  const row = sec.getByTestId("named-agent-row-work");
  await expect(row.getByTestId("named-agent-row-model")).toContainText("一覧に無い");
  await row.getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "変更" }).click();
  await expect(sec.getByTestId("named-agent-edit-model-notice")).toContainText("選び直してください");
  await page.screenshot({ path: "node_modules/.cache/bantou-e2e/shots/agent-model-edit.png" });
  await sec.getByTestId("named-agent-edit-name").fill("work2");
  await sec.getByTestId("named-agent-edit-save").click();
  await expect(sec.getByTestId("named-agent-row-work2")).toBeVisible();
  let up = (await ops(page)).filter((o) => o.op === "UpdateNamedAgent");
  expect(up).toHaveLength(1);
  expect("defaultModelId" in up[0]!.vars).toBe(false);
  await sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "変更" }).click();
  await sec.getByTestId("named-agent-edit-model-select").selectOption("sonnet");
  await sec.getByTestId("named-agent-edit-save").click();
  await expect(sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-row-model")).toContainText("Sonnet");
  up = (await ops(page)).filter((o) => o.op === "UpdateNamedAgent");
  expect(up[1]!.vars.defaultModelId).toBe("sonnet");
});

test("set default: the mark moves, the button of the default row is off, a double press is one request, a failure restores", async ({ page }) => {
  const sec = await open(page);
  await expect(sec.getByTestId("named-agents-default-select")).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-set-default")).toBeDisabled();
  await page.screenshot({ path: "node_modules/.cache/bantou-e2e/shots/agent-model-list.png" });
  await mock(page, (m) => { m.failNextAgentOp = "x"; m.failAgentCode = null; });
  const work = sec.getByTestId("named-agent-row-work");
  await work.getByTestId("named-agent-row-set-default").click();
  await expect(sec.getByTestId("named-agents-default-error")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-default")).toBeVisible();
  await mock(page, (m) => { m.agentOpDelayMs = 300; });
  await work.getByTestId("named-agent-row-set-default").dblclick({ force: true });
  await expect(work.getByTestId("named-agent-row-default")).toBeVisible();
  await expect(work.getByTestId("named-agent-row-set-default")).toBeDisabled();
  expect((await ops(page)).filter((o) => o.op === "SetDefaultAgent")).toHaveLength(2);
});

test("an older center (no model fields): the model field says to update; add / edit / default still work", async ({ page }) => {
  const sec = await open(page, false);
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  await sec.getByTestId("named-agent-add").click();
  await page.getByTestId("wizard-next").click();
  await expect(page.getByTestId("wizard-model-old")).toHaveText("center を更新すると選べます");
  await page.getByTestId("wizard-name").fill("fresh");
  await page.getByTestId("wizard-save").click();
  await expect(page.getByTestId("add-agent-wizard")).toHaveAttribute("data-step", "login");
  await page.getByTestId("wizard-close-login").click();
  const row = sec.getByTestId("named-agent-row-work");
  await row.getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "変更" }).click();
  await expect(sec.getByTestId("named-agent-edit-model-old")).toBeVisible();
  await sec.getByTestId("named-agent-edit-save").click();
  await row.getByTestId("named-agent-row-set-default").click();
  await expect(row.getByTestId("named-agent-row-default")).toBeVisible();
});
