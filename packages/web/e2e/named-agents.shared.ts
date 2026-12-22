import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// W43: named agents on the web (the same checks as the desktop's e2e/named-agents.spec.ts), at PC and phone width.
// 0.1.111: every agent is alike (no default ones).
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", loginHome: "TERMINAL" },
  { ...base, id: "codex", name: "codex", kind: "codex", versionReason: "版を読めない", loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 },
];
const BOTH = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } },
];

const ops = (stack: Stack, name: string) => stack.mutations.filter((m) => m.name === name);

async function openSettings(page: Page, stack: Stack, named: Record<string, unknown>[] = AGENTS) {
  stack.setSessions(["alpha"]);
  stack.setAgentsV2(true);
  stack.setAgentLoginSupported(true);
  stack.setNamedAgents(named);
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

/** The center does not find codex's executable: the wizard asks where it is. */
const CODEX_MISSING = BOTH.map((k) => (k.id === "codex" ? { ...k, available: false, reason: "実行 file が見つからない" } : k));

async function addFlow(page: Page, stack: Stack) {
  const sec = await openSettings(page, stack);
  stack.center.tools.set("agent_list", CODEX_MISSING);
  await sec.getByTestId("named-agent-add").click();
  const wiz = page.getByTestId("add-agent-wizard");
  await wiz.getByTestId("wizard-kind-codex").click();
  await expect(wiz.getByTestId("wizard-missing")).toContainText("npm i -g @openai/codex");
  await expect(wiz.getByTestId("wizard-next")).toBeDisabled();
  await wiz.getByTestId("wizard-path").fill("/x/missing");
  await wiz.getByTestId("wizard-path-check").click();
  await expect(wiz.getByTestId("wizard-path-result")).toHaveText("実行 file が見つからない");
  await wiz.getByTestId("wizard-path").fill("/x/codex");
  await wiz.getByTestId("wizard-path-check").click();
  await expect(wiz.getByTestId("wizard-path-result")).toContainText("9.9.9");
  await wiz.getByTestId("wizard-next").click();
  await wiz.getByTestId("wizard-name").fill("work");
  await expect(wiz).toContainText("既に使われている名前");
  await expect(wiz.getByTestId("wizard-save")).toBeDisabled();
  await wiz.getByTestId("wizard-name").fill("over-limit");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz.getByTestId("wizard-error")).toContainText("50 個まで");
  await wiz.getByTestId("wizard-name").fill("cx");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "login");
  await wiz.getByTestId("wizard-close-login").click();
  await expect(wiz).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-row-cx")).toBeVisible();
  expect(ops(stack, "createNamedAgent").at(-1)!.variables).toEqual({ name: "cx", kind: "codex", path: "/x/codex" });
  expect(ops(stack, "checkAgentExecutable").at(-1)!.variables).toEqual({ kind: "codex", path: "/x/codex" });
  stack.center.tools.delete("agent_list");
  return sec;
}

/** #120: the center's tab row: the names cut short, where the chosen tab is, and whether the page goes sideways. */
function centerTabRow(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('[data-testid="center-tabs"] [role="tablist"]')!;
    const row = list.getBoundingClientRect();
    const inRow = (r: DOMRect) => r.left >= row.left - 1 && r.right <= row.right + 1;
    const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    const label = (t: HTMLElement) => t.querySelector<HTMLElement>('[data-slot="label"]')!;
    const active = tabs.find((t) => t.dataset.state === "active")!;
    const at = active.getBoundingClientRect();
    const mark = active.querySelector<HTMLElement>('[data-testid^="center-tab-dirty-"]');
    const indicator = list.querySelector<HTMLElement>('[data-slot="indicator"]')?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - window.innerWidth,
      cut: tabs.map(label).filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent),
      slides: list.scrollWidth - list.clientWidth,
      scrollLeft: list.scrollLeft,
      active: label(active).textContent,
      // the chosen tab is whole in the row's view, its 未保存 mark too
      activeInView: inRow(at) && (!mark || inRow(mark.getBoundingClientRect())),
      // the chosen mark (indicator) lies under the chosen tab
      indicatorOnActive: !!indicator && Math.abs(indicator.left - at.left) <= 1 && Math.abs(indicator.width - at.width) <= 1,
    };
  });
}

/** Opens the center view and leaves 共通の設定 and OpenSpec with a change not saved (each tab gets 未保存); OpenSpec is chosen. */
async function centerWithUnsaved(page: Page, stack: Stack) {
  stack.setSessions(["alpha"]);
  await page.goto("/");
  await page.getByTestId("open-center").click();
  const tabs = page.getByTestId("center-tabs");
  await tabs.getByRole("tab", { name: "共通の設定", exact: true }).click();
  await page.getByTestId("center-worker-args").fill("--verbose");
  await expect(page.getByTestId("center-tab-dirty-common")).toBeVisible();
  await tabs.getByRole("tab", { name: "OpenSpec", exact: true }).click();
  await page.getByTestId("center-openspec-url").fill("http://127.0.0.1:9/mcp");
  await expect(page.getByTestId("center-tab-dirty-openspec")).toBeVisible();
}

const WHOLE = { cut: [], sideways: true, activeInView: true, indicatorOnActive: true };
const wholeRow = async (page: Page) => {
  const r = await centerTabRow(page);
  return { cut: r.cut, sideways: r.sideways <= 0, activeInView: r.activeInView, indicatorOnActive: r.indicatorOnActive };
};

export function namedAgentsTests() {
  test("named agents: the list (every agent alike; no version shows the reason)", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    await expect(sec.locator("li")).toHaveCount(3);
    const claude = sec.getByTestId("named-agent-row-claude");
    await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(0);
    await expect(sec).not.toContainText("（既定）");
    await expect(claude.getByTestId("named-agent-row-path")).toHaveText("実行 file は既定の場所 · 2.0.0");
    await expect(sec.getByTestId("named-agent-row-menu")).toHaveCount(3);
    await expect(sec.getByTestId("named-agent-row-login-button")).toHaveCount(3);
    await expect(sec.getByTestId("named-agent-row-codex").getByTestId("named-agent-row-path")).toHaveText("実行 file は既定の場所 · 版を読めない");
    const work = sec.getByTestId("named-agent-row-work");
    await expect(work.getByTestId("named-agent-row-path")).toHaveText("/opt/claude · 2.1.0");
    await expect(work.getByTestId("named-agent-row-sessions")).toHaveText("session 1");
  });

  test("named agents: a warning (group write) shows apart from refusals, in the list and the check", async ({ page, stack }) => {
    const warning = "path の親の dir に group の書き込み権が在る";
    const sec = await openSettings(page, stack, [...AGENTS, { ...base, id: "a3", name: "gw", kind: "claude", path: "/opt/groupw/claude", version: "2.1.0", warning }]);
    stack.center.tools.set("agent_list", CODEX_MISSING);
    await expect(sec.getByTestId("named-agent-row-gw").getByTestId("named-agent-row-warning")).toHaveText(`注意: ${warning}`);
    await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-warning")).toHaveCount(0);
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-kind-codex").click();
    await page.getByTestId("wizard-path").fill("/x/groupw/codex");
    await page.getByTestId("wizard-path-check").click();
    await expect(page.getByTestId("wizard-path-result")).toContainText("9.9.9");
    await expect(page.getByTestId("wizard-path-result")).toHaveClass(/text-cork-muted/);
    await expect(page.getByTestId("wizard-path-warning")).toHaveText(`注意: ${warning}`);
    await expect(page.getByTestId("wizard-path-warning")).toHaveClass(/text-cork-warning-text/);
    stack.center.tools.delete("agent_list");
  });

  test("named agents: add (kind → path → check → name → save) and the refusals", async ({ page, stack }) => {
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
    await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
    const w2 = sec.getByTestId("named-agent-row-work2");
    await w2.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "外す" }).click();
    await sec.getByTestId("named-agent-remove-ok").click();
    await expect(sec.getByTestId("named-agent-row-work2")).toHaveCount(0);
    expect(ops(stack, "deleteNamedAgent").at(-1)!.variables).toEqual({ id: "a2" });
  });

  test("named agents: the add dialog's choices are the agents of the settings; each one is sent by its id", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setAgentsV2(true);
    stack.setNamedAgents(AGENTS);
    stack.center.tools.set("agent_list", BOTH);
    await page.goto("/");
    for (const [label, id, name] of [["work（Claude）", "a2", "pm-named"], ["claude（Claude）", "claude", "pm-plain"]] as const) {
      await page.getByTestId("open-add-session").click();
      const dlg = page.getByTestId("add-dialog");
      await expect(dlg.getByTestId("add-agent")).toHaveCount(0);
      await expect(dlg.getByTestId("add-agent-block")).toHaveText("エージェントを選ぶと作成できる");
      await dlg.getByTestId("add-name").fill(name);
      await dlg.getByTestId("add-folder").fill(`/work/${name}`);
      await expect(dlg.getByTestId("add-create")).toBeDisabled();
      await dlg.getByTestId("add-named-agent").getByText(label).click();
      await dlg.getByTestId("add-create").click();
      await expect(dlg).toBeHidden();
      expect(ops(stack, "createSession").at(-1)!.variables.agentId).toBe(id);
    }
    stack.center.tools.delete("agent_list");
  });

  test("center tabs (#120): every name is whole with 未保存 marks, the chosen tab is in view, the page does not go sideways", async ({ page, stack }) => {
    await centerWithUnsaved(page, stack);
    await expect.poll(() => wholeRow(page)).toEqual(WHOLE);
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
      // #120: the center's tab row (role=tablist) slides sideways by design; it has its own test below
      const sideways = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("*")].some((e) => !e.matches('[data-testid="center-tabs"] [role="tablist"]') && e.scrollWidth > e.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(e).overflowX)) || document.documentElement.scrollWidth > 390);
      expect(sideways).toBe(false);
    });

    test("the center's tab row slides (#120): whole names, the chosen tab comes into view, the page does not go sideways", async ({ page, stack, browserName, isMobile }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/");
      await page.getByTestId("open-center").click();
      const tabs = page.getByTestId("center-tabs");
      await expect(tabs.getByRole("tab", { name: "状態", exact: true })).toHaveAttribute("data-state", "active");
      // (a) (b): the row is wider than the dialog, yet no name is cut and the page does not go sideways
      const first = await centerTabRow(page);
      expect(first.slides).toBeGreaterThan(0);
      expect(first.sideways).toBeLessThanOrEqual(0);
      expect(first.cut).toEqual([]);
      // (c): a tap on the tab that peeks in at the row's right end chooses it and brings it whole into view (the next one
      // peeks in then), up to the last tab. The tap is at a point (no scroll by the test runner): the row moves by itself.
      const LAST = "エージェントプラグイン管理";
      // (read again each time: the dialog moves up or down as the chosen tab's panel changes its height)
      const rowBox = async () => (await tabs.getByRole("tablist").boundingBox())!;
      for (let i = 0; i < 6 && (await centerTabRow(page)).active !== LAST; i++) {
        const before = (await centerTabRow(page)).active;
        const row = await rowBox();
        await page.touchscreen.tap(row.x + row.width - 6, row.y + row.height / 2);
        await expect.poll(async () => {
          const r = await centerTabRow(page);
          return r.active !== before && r.activeInView && r.indicatorOnActive;
        }).toBe(true);
      }
      expect((await centerTabRow(page)).active).toBe(LAST);
      // the wheel slides the row back to its start; the chosen mark stays under the chosen tab
      // (Playwright has no wheel in mobile WebKit: the E2E_WEBKIT=1 phone project leaves this step out)
      if (!(browserName === "webkit" && isMobile)) {
        const row = await rowBox();
        await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
        await page.mouse.wheel(0, -2000);
        await expect.poll(async () => (await centerTabRow(page)).scrollLeft).toBe(0);
        expect((await centerTabRow(page)).indicatorOnActive).toBe(true);
      }
      // the keys reach both ends, each chosen tab in view
      await tabs.getByRole("tab", { name: LAST, exact: true }).focus();
      for (const [key, name] of [["Home", "状態"], ["End", LAST]] as const) {
        await page.keyboard.press(key);
        await expect.poll(async () => {
          const r = await centerTabRow(page);
          return r.active === name && r.activeInView && r.indicatorOnActive;
        }).toBe(true);
      }
      // (d): with 未保存 on two tabs no name is cut, and the chosen one is whole in view with its mark
      await centerWithUnsaved(page, stack);
      await expect.poll(() => wholeRow(page)).toEqual(WHOLE);
    });
  });
}
