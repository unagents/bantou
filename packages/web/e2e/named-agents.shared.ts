import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// W43: named agents on the web (the same checks as the desktop's e2e/named-agents.spec.ts), at PC and phone width.
const base = { path: null, version: null, versionReason: null, warning: null, login: "UNKNOWN", sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", isDefault: true, version: "2.0.0" },
  { ...base, id: "codex", name: "codex", kind: "codex", isDefault: true, versionReason: "版を読めない" },
  { ...base, id: "a2", name: "work", kind: "claude", isDefault: false, path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 },
];
const BOTH = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } },
];

const ops = (stack: Stack, name: string) => stack.mutations.filter((m) => m.name === name);

async function openSettings(page: Page, stack: Stack) {
  stack.setSessions(["alpha"]);
  stack.setNamedAgents(AGENTS);
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

async function addFlow(page: Page, stack: Stack) {
  const sec = await openSettings(page, stack);
  await sec.getByTestId("named-agent-add").click();
  await sec.getByTestId("named-agent-name").fill("work");
  await sec.getByTestId("named-agent-kind").getByText("Codex").click();
  await sec.getByTestId("named-agent-path").fill("/x/missing");
  await sec.getByTestId("named-agent-check").click();
  await expect(sec.getByTestId("named-agent-check-result")).toHaveText("実行 file が見つからない");
  await sec.getByTestId("named-agent-save").click();
  await expect(sec.getByTestId("named-agent-add-error")).toContainText("名前が重複しています");
  await sec.getByTestId("named-agent-name").fill("cx");
  await sec.getByTestId("named-agent-save").click();
  await expect(sec.getByTestId("named-agent-add-error")).toContainText("path の検査に失敗");
  await sec.getByTestId("named-agent-path").fill("/x/codex");
  await sec.getByTestId("named-agent-check").click();
  await expect(sec.getByTestId("named-agent-check-result")).toContainText("9.9.9");
  await sec.getByTestId("named-agent-save").click();
  await expect(sec.getByTestId("named-agent-row-cx")).toBeVisible();
  await expect(sec.getByTestId("named-agent-form")).toHaveCount(0);
  expect(ops(stack, "createNamedAgent").at(-1)!.variables).toEqual({ name: "cx", kind: "codex", path: "/x/codex" });
  expect(ops(stack, "checkAgentExecutable").at(-1)!.variables).toEqual({ kind: "codex", path: "/x/codex" });
  return sec;
}

export function namedAgentsTests() {
  test("named agents: the list (2 defaults and a named one; no version shows the reason)", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    await expect(sec.locator("li")).toHaveCount(3);
    const claude = sec.getByTestId("named-agent-row-claude");
    await expect(claude.getByTestId("named-agent-row-default")).toBeVisible();
    await expect(claude.getByTestId("named-agent-row-path")).toHaveText("既定 · 2.0.0");
    await expect(claude.getByTestId("named-agent-row-menu")).toHaveCount(0);
    await expect(sec.getByTestId("named-agent-row-codex").getByTestId("named-agent-row-path")).toHaveText("既定 · 版を読めない");
    const work = sec.getByTestId("named-agent-row-work");
    await expect(work.getByTestId("named-agent-row-path")).toHaveText("/opt/claude · 2.1.0");
    await expect(work.getByTestId("named-agent-row-sessions")).toHaveText("session 1");
  });

  test("named agents: a warning (group write) shows apart from refusals, in the list and the check", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setNamedAgents([...AGENTS, { ...base, id: "a3", name: "gw", kind: "claude", isDefault: false, path: "/opt/groupw/claude", version: "2.1.0", warning: "path の親の dir に group の書き込み権が在る" }]);
    await page.goto("/");
    await page.getByTestId("open-center").click();
    await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
    const sec = page.getByTestId("named-agents");
    await expect(sec.getByTestId("named-agent-row-gw").getByTestId("named-agent-row-warning")).toHaveText("注意: path の親の dir に group の書き込み権が在る");
    await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-warning")).toHaveCount(0);
    await sec.getByTestId("named-agent-add").click();
    await sec.getByTestId("named-agent-path").fill("/x/groupw/claude");
    await sec.getByTestId("named-agent-check").click();
    await expect(sec.getByTestId("named-agent-check-result")).toContainText("9.9.9");
    await expect(sec.getByTestId("named-agent-check-result")).toHaveClass(/text-cork-muted/);
    await expect(sec.getByTestId("named-agent-check-warning")).toHaveText("注意: path の親の dir に group の書き込み権が在る");
    await expect(sec.getByTestId("named-agent-check-warning")).toHaveClass(/text-cork-warning-text/);
  });

  test("named agents: add (name → kind → path → check → save) and the center's refusals", async ({ page, stack }) => {
    await addFlow(page, stack);
  });

  test("named agents: change and remove; one in use cannot be removed", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    const work = sec.getByTestId("named-agent-row-work");
    await work.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "外す" }).click();
    await sec.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-remove-error")).toContainText("pm-a");
    await work.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await sec.getByTestId("named-agent-edit-name").fill("work2");
    await sec.getByTestId("named-agent-edit-path").fill("/opt/claude2");
    await sec.getByTestId("named-agent-edit-save").click();
    await expect(sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-next-start")).toHaveText("次の起動から使う session: pm-a");
    expect(ops(stack, "updateNamedAgent").at(-1)!.variables).toEqual({ id: "a2", name: "work2", path: "/opt/claude2", clearPath: null });
    stack.setNamedAgents([...AGENTS.slice(0, 2), { ...AGENTS[2]!, name: "work2", sessions: [], sessionCount: 0 }]);
    await page.getByTestId("center-tabs").getByRole("tab", { name: "共通の設定", exact: true }).click();
    await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
    const w2 = sec.getByTestId("named-agent-row-work2");
    await w2.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "外す" }).click();
    await sec.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-row-work2")).toHaveCount(0);
    expect(ops(stack, "deleteNamedAgent").at(-1)!.variables).toEqual({ id: "a2" });
  });

  test("named agents: the add dialog sends the agentId of a named one; a default one creates as before", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setNamedAgents(AGENTS);
    stack.center.tools.set("agent_list", BOTH);
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    let dlg = page.getByTestId("add-dialog");
    const pick = dlg.getByTestId("add-named-agent");
    await expect(pick.getByText("work（Claude）")).toBeVisible();
    await expect(dlg.getByTestId("add-agent")).toHaveCount(0);
    await pick.getByText("work（Claude）").click();
    await dlg.getByTestId("add-name").fill("pm-named");
    await dlg.getByTestId("add-folder").fill("/work/pm-named");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    expect(ops(stack, "createSession").at(-1)!.variables.agentId).toBe("a2");

    await page.getByTestId("open-add-session").click();
    dlg = page.getByTestId("add-dialog");
    await dlg.getByTestId("add-named-agent").getByText("Claude（既定）").click();
    await dlg.getByTestId("add-name").fill("pm-plain");
    await dlg.getByTestId("add-folder").fill("/work/pm-plain");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    const last = ops(stack, "createSession").at(-1)!.variables;
    expect(last.agentId ?? undefined).toBeUndefined();
    expect(last.agent ?? undefined).toBeUndefined();
    stack.center.tools.delete("agent_list");
  });

  test("named agents: an older center (no namedAgents) keeps the add dialog's kinds", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setNamedAgents(null);
    stack.center.tools.set("agent_list", BOTH);
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await expect(dlg.getByTestId("add-agent")).toBeVisible();
    await expect(dlg.getByTestId("add-named-agent")).toHaveCount(0);
    stack.center.tools.delete("agent_list");
  });
}

/** Phone width (390x844): the list and the add flow work, no sideways scroll. */
export function namedAgentsPhoneTests() {
  test.describe("named agents at 390x844", () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test("the list and the add flow work without a sideways scroll", async ({ page, stack }) => {
      const sec = await addFlow(page, stack);
      await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu")).toBeVisible();
      const box = await sec.getByTestId("named-agent-row-cx").boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      const sideways = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("*")].some((e) => e.scrollWidth > e.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(e).overflowX)) || document.documentElement.scrollWidth > 390);
      expect(sideways).toBe(false);
    });
  });
}
