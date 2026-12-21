import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";
import { MODEL_KINDS } from "../../ui/e2e/agent-model.shared";

// The agent removal confirmation (estimate + handover) on the web, at PC and phone width.
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const CLAUDE = { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0" };
const CODEX = { ...base, id: "codex", name: "codex", kind: "codex" };
const WORK = { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 };
const handovers = (stack: Stack) => stack.mutations.filter((m) => m.name === "deleteNamedAgentWithHandover");

export async function openAgents(page: Page, stack: Stack, named: Record<string, unknown>[], delay = true) {
  stack.setSessions(["alpha"]);
  stack.setAgentsV2(true);
  stack.setAgentLoginSupported(true);
  stack.setNamedAgents(named);
  if (delay) stack.setAgentDelete({ on: true });
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}
async function openRemove(page: Page, sec: ReturnType<Page["getByTestId"]>, name: string) {
  await sec.getByTestId(`named-agent-row-${name}`).getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "外す" }).click();
  return sec.getByTestId("named-agent-remove-confirm");
}

export function agentDeleteTests() {
  test("remove: no session uses it", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, WORK]);
    const c = await openRemove(page, sec, "codex");
    await expect(c).toContainText("使っているセッションはありません");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-row-codex")).toHaveCount(0);
    expect(handovers(stack).at(-1)!.variables).toMatchObject({ id: "codex", confirmed: true, expected: { movingCount: 0, deferredCount: 0, willBeUnassigned: false } });
  });

  test("remove: one session moves to the target agent", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, WORK]);
    const c = await openRemove(page, sec, "work");
    await expect(c).toContainText("移行先: claude");
    await expect(c).toContainText("移るセッション: 1 件");
    await expect(c).not.toContainText("後から移る");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
  });

  test("remove: a running session moves later", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, WORK]);
    stack.setAgentDelete({ running: ["pm-a"] });
    const c = await openRemove(page, sec, "work");
    await expect(c).toContainText("実行中で、後から移るセッション: 1 件");
    await expect(c.getByTestId("named-agent-remove-line").filter({ hasText: /^移るセッション/ })).toHaveCount(0);
  });

  test("remove: the last agent warns that the sessions stop", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [WORK]);
    const c = await openRemove(page, sec, "work");
    await expect(c).toContainText("セッションは止まり、次にエージェントを追加するまで起動できません");
    await expect(c).not.toContainText("移行先");
    // no agent is left to move to: not "移るセッション", and not "移しました" after it
    await expect(c).toContainText("使っているセッション: 1 件");
    await expect(c).not.toContainText("移るセッション");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-remove-result")).toHaveText("「work」を外しました。使っていた 1 件のセッションは、次にエージェントを追加するまで起動できません");
  });

  test("remove: a failure keeps the row and shows the reason; a double press sends once", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, WORK]);
    stack.setAgentOp({ failNext: "移せなかった: 理由X" });
    const c = await openRemove(page, sec, "codex");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(c.getByTestId("named-agent-remove-error")).toContainText("理由X");
    await expect(sec.getByTestId("named-agent-row-codex")).toBeVisible();
    stack.setAgentOp({ delayMs: 500 });
    await c.getByTestId("named-agent-remove-ok").dblclick({ force: true });
    await expect(sec.getByTestId("named-agent-row-codex")).toHaveCount(0);
    expect(handovers(stack)).toHaveLength(2);
  });

  test("remove: the estimate changed, nothing is removed until the new estimate is confirmed", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, { ...WORK, sessions: ["pm-a", "pm-b"], sessionCount: 2 }]);
    stack.setAgentDelete({ differNext: true });
    const c = await openRemove(page, sec, "work");
    await expect(c).toContainText("移るセッション: 2 件");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(c.getByTestId("named-agent-remove-note")).toContainText("まだ外していません");
    await expect(c).toContainText("モデル changed-model");
    await expect(sec.getByTestId("named-agent-row-work")).toBeVisible();
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
    expect(handovers(stack)).toHaveLength(2);
    expect((handovers(stack)[1].variables as { expected: { targetModelId: string } }).expected.targetModelId).toBe("changed-model");
  });

  test("remove: only the counts changed, it is removed and the actual counts are shown", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, { ...WORK, sessions: ["pm-a", "pm-b"], sessionCount: 2 }]);
    stack.setAgentDelete({ countNext: true });
    const c = await openRemove(page, sec, "work");
    await expect(c).toContainText("移るセッション: 2 件");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
    await expect(sec.getByTestId("named-agent-remove-result")).toContainText("1 件のセッションを移しました");
    await expect(sec.getByTestId("named-agent-remove-result")).toContainText("1 件は実行中なので、終わってから移ります");
    await expect(sec.getByTestId("named-agent-remove-result")).toContainText("確かめた時より 1 件少なく移りました");
    expect(handovers(stack)).toHaveLength(1);
  });

  test("remove: an older center keeps the old removal and its refusal", async ({ page, stack }) => {
    const sec = await openAgents(page, stack, [CLAUDE, CODEX, WORK], false);
    const c = await openRemove(page, sec, "work");
    await expect(c).not.toContainText("移行先");
    await c.getByTestId("named-agent-remove-ok").click();
    await expect(c.getByTestId("named-agent-remove-error")).toContainText("pm-a");
    expect(handovers(stack)).toHaveLength(0);
  });
}

/** 320 wide: the last-agent warning fits and the buttons stay inside. */
export function agentDelete320Tests() {
  test.describe("320", () => {
    test.use({ viewport: { width: 320, height: 640 } });
    test("remove: the confirmation under a long list comes into view; models are said by their names", async ({ page, stack }) => {
      stack.setAgents112(true); stack.setAgentsModel(true);
      stack.center.tools.set("agent_list", MODEL_KINDS);
      try {
        const sec = await openAgents(page, stack, [{ ...CLAUDE, defaultModelId: "opus", defaultModelUsable: true }, CODEX, WORK]);
        await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-model")).toHaveText("モデル Opus");
        const c = await openRemove(page, sec, "work");
        await expect(c).toContainText("移行先: claude（モデル Opus）");
        await expect(c.getByTestId("named-agent-remove-ok")).toBeInViewport({ ratio: 0.9 });
      } finally {
        stack.center.tools.delete("agent_list");
      }
    });
    test("remove: the confirmation fits", async ({ page, stack }) => {
      const sec = await openAgents(page, stack, [WORK]);
      const c = await openRemove(page, sec, "work");
      await expect(c).toContainText("起動できません");
      const box = await c.getByTestId("named-agent-remove-ok").boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
}
