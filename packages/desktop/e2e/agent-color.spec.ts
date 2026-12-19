// 0.1.112: the agent's colour (the session icons follow it), no agent name on the rows / header, the new-session default.
import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

type M = {
  center: { enabled: boolean };
  agentsV2: boolean;
  agents112: boolean;
  agentLoginSupported: boolean;
  namedAgents: Record<string, unknown>[] | null;
  createAgentIds: unknown[];
  centerAgents: Record<string, unknown>[];
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  centerAgentSet: (id: string, patch: Record<string, unknown>) => void;
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
};
test.use({ seed: boardSeed });

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const HEX = { indigo: "#6366f1", rose: "#fb7185", sky: "#38bdf8", lime: "#a3e635" };
const seedNamed = (page: Page, named: Record<string, unknown>[], more: Partial<M> = {}) =>
  page.addInitScript(([n, x, both]) => {
    const m = (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__;
    Object.assign(m, { agentsV2: true, agents112: true, agentLoginSupported: true, namedAgents: n, centerAgents: both }, x);
    m.center.enabled = true;
  }, [named, more, BOTH] as const);

const kind = (id: string, label: string) => ({ id, label, available: true, reason: null, capabilities: { label, remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } });
const BOTH = [kind("claude", "Claude"), kind("codex", "Codex")];
const agent = (id: string, name: string, k: string, color: string, more = {}) => ({ path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, isNewSessionDefault: false, id, name, kind: k, color, ...more });
const AGENTS = [agent("claude", "claude", "claude", "indigo", { isNewSessionDefault: true }), agent("codex", "codex", "codex", "sky"), agent("a2", "work", "claude", "rose")];
const put = (page: Page, e: Record<string, unknown>) =>
  mock(page, (m, x) => { m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", activity: "idle", model: null, capabilities: x.agent === "codex" ? { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } : { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" }, ...x }); m.centerSessionsChanged("changed", String(x.name)); }, e);
const iconColor = (page: Page, name: string) => sideRow(page, name).getByTestId("side-agent-icon").getAttribute("data-agent-color");
const sessions = async (page: Page) => {
  await put(page, { name: "sa", agent: "claude", agentId: "claude", agentName: "claude" });
  await put(page, { name: "sb", agent: "codex", agentId: "codex", agentName: "codex" });
  await put(page, { name: "sc", agent: "claude", agentId: "a2", agentName: "work" });
};

test("session list and header: the icon takes the agent's colour, no agent name is written, a colour change follows without a reload", async ({ page }) => {
  await seedNamed(page, AGENTS);
  await page.goto("/");
  await sessions(page);
  await expect.poll(() => iconColor(page, "sc")).toBe(HEX.rose);
  expect(await iconColor(page, "sa")).toBe(HEX.indigo);
  expect(await iconColor(page, "sb")).toBe(HEX.sky);
  for (const n of ["sa", "sb", "sc"]) {
    await expect(sideRow(page, n).getByTestId("agent-mark")).toHaveCount(0);
    await expect(sideRow(page, n)).not.toContainText(/claude|codex|work/i);
  }
  // spoken names: the agent's name; a removed agent says so
  await expect(sideRow(page, "sc").getByTestId("side-agent-icon")).toHaveAttribute("role", "img");
  await expect(sideRow(page, "sc").getByTestId("side-agent-icon")).toHaveAttribute("aria-label", "エージェント: work");
  await put(page, { name: "sg", agent: "claude", agentId: "a-gone", agentName: "a-gone" });
  await expect(sideRow(page, "sg").getByTestId("side-agent-icon")).toHaveAttribute("aria-label", "エージェントが無い");
  await pickSession(page, "sc");
  await expect(page.getByTestId("session-bar").getByTestId("session-bar-icon")).toHaveAttribute("aria-label", /work/);
  const bar = page.getByTestId("session-bar");
  await expect(bar.getByTestId("session-bar-icon")).toHaveAttribute("data-agent-color", HEX.rose);
  await expect(bar.getByTestId("session-model-mark")).toContainText("既定");
  await expect(bar).not.toContainText("Claude");
  await expect(bar).not.toContainText("work");
  // changed on the center (another screen): the open list and header follow
  await mock(page, (m) => m.centerAgentSet("a2", { color: "lime" }));
  await expect(sideRow(page, "sc").getByTestId("side-agent-icon")).toHaveAttribute("data-agent-color", HEX.lime);
  await expect(bar.getByTestId("session-bar-icon")).toHaveAttribute("data-agent-color", HEX.lime);
  // a session whose agent is gone: grey
  await put(page, { name: "sd", agent: "claude", agentId: "a-gone", agentName: "a-gone" });
  await expect(sideRow(page, "sd").getByTestId("side-agent-icon")).toHaveAttribute("data-agent-color", "#64748b");
});

test("settings: choose a colour for an agent (8 colours), the list and the icons change", async ({ page }) => {
  await seedNamed(page, AGENTS);
  await page.goto("/");
  await sessions(page);
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const row = page.getByTestId("named-agent-row-work");
  await expect(row.getByTestId("named-agent-row-color")).toHaveAttribute("data-color", "rose");
  await row.getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "変更" }).click();
  const picker = row.getByTestId("named-agent-edit-color");
  await expect(picker.getByRole("radio")).toHaveCount(8);
  await expect(picker.getByTestId("agent-color-rose")).toHaveAttribute("aria-checked", "true");
  await picker.getByTestId("agent-color-sky").click();
  await row.getByTestId("named-agent-edit-save").click();
  await expect(row.getByTestId("named-agent-row-color")).toHaveAttribute("data-color", "sky");
  expect(await page.evaluate(() => (window as never as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.namedAgentOps.filter((o) => o.op === "UpdateNamedAgent").map((o) => o.vars.color))).toEqual(["sky"]);
  await page.keyboard.press("Escape");
  await expect.poll(() => iconColor(page, "sc")).toBe(HEX.sky);
});

test("new-session default: chosen in the settings, marked in the list, selected in the add dialog (and creatable as it is); removing it leaves none", async ({ page }) => {
  await seedNamed(page, AGENTS);
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-default")).toHaveText("新しい session の既定");
  await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(1);
  await expect(sec).not.toContainText("メイン");
  await sec.getByTestId("named-agents-default-select").selectOption("a2");
  await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-default")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(1);
  await page.keyboard.press("Escape");
  // the add dialog starts with it chosen: create without choosing
  await page.getByTestId("open-add-session").click();
  const dlg = page.getByTestId("add-dialog");
  await expect(dlg.getByTestId("add-named-agent").getByRole("radio", { name: /work/ })).toBeChecked();
  await dlg.getByTestId("add-name").fill("made-default");
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect(await page.evaluate(() => (window as never as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.createAgentIds)).toEqual(["a2"]);
  // the choice can be changed
  await page.getByTestId("open-add-session").click();
  await dlg.getByTestId("add-named-agent").getByText("codex（Codex）").click();
  await expect(dlg.getByTestId("add-named-agent").getByRole("radio", { name: /codex/ })).toBeChecked();
  await page.keyboard.press("Escape");
  // none
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  await sec.getByTestId("named-agents-default-select").selectOption("");
  await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("open-add-session").click();
  await expect(dlg.getByTestId("add-named-agent").getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(dlg.getByTestId("add-agent-block")).toHaveText("エージェントを選ぶと作成できる");
});

test("first run: the first agent added becomes the new-session default and has a starting colour", async ({ page }) => {
  await seedNamed(page, []);
  await page.goto("/");
  const wiz = page.getByTestId("add-agent-wizard");
  await expect(wiz).toBeVisible();
  await page.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-color").getByTestId("agent-color-indigo")).toHaveAttribute("aria-checked", "true");
  await wiz.getByTestId("wizard-color").getByTestId("agent-color-emerald").click();
  await page.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "login");
  await page.getByTestId("wizard-close-login").click();
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const row = page.getByTestId("named-agent-row-claude");
  await expect(row.getByTestId("named-agent-row-default")).toBeVisible();
  await expect(row.getByTestId("named-agent-row-color")).toHaveAttribute("data-color", "emerald");
  await expect(page.getByTestId("named-agents-default-select")).toHaveValue("a0");
});

test("a 0.1.111 center (no colour, no default): icons stay purple, no colour or default choice, nothing breaks", async ({ page }) => {
  await seedNamed(page, AGENTS.map(({ color: _c, isNewSessionDefault: _d, ...a }) => a), { agents112: false });
  await page.goto("/");
  await sessions(page);
  await expect.poll(() => iconColor(page, "sc")).toBe(HEX.indigo);
  expect(await iconColor(page, "sb")).toBe(HEX.indigo);
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  await expect(sec.getByTestId("named-agents-default-select")).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-row-color")).toHaveCount(0);
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "変更" }).click();
  await expect(sec.getByTestId("named-agent-edit-color")).toHaveCount(0);
});

test("removing the default row leaves no default (nothing else becomes it)", async ({ page }) => {
  await seedNamed(page, AGENTS);
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-default")).toBeVisible();
  await sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "外す" }).click();
  await sec.getByTestId("named-agent-remove-ok").click();
  await expect(sec.getByTestId("named-agent-row-claude")).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(0);
  await expect(sec.getByTestId("named-agents-default-select")).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.getByTestId("open-add-session").click();
  await expect(page.getByTestId("add-dialog").getByTestId("add-named-agent").getByRole("radio", { checked: true })).toHaveCount(0);
});

test("a default agent that cannot be used (its kind is not available) is not chosen from the start; it is marked and says why", async ({ page }) => {
  await seedNamed(page, AGENTS.map((a) => ({ ...a, isNewSessionDefault: a.id === "codex" })), { centerAgents: [BOTH[0]!, { ...BOTH[1]!, available: false, reason: "実行 file が見つからない" }] });
  await page.goto("/");
  await page.getByTestId("open-add-session").click();
  const dlg = page.getByTestId("add-dialog");
  const group = dlg.getByTestId("add-named-agent");
  await expect(group.getByRole("radio", { name: /codex/ })).toBeDisabled();
  await expect(group).toContainText("実行 file が見つからない（新しい session の既定）");
  await expect(group.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(dlg.getByTestId("add-agent-block")).toHaveText("エージェントを選ぶと作成できる");
  await group.getByText("claude（Claude）").click();
  await dlg.getByTestId("add-name").fill("chosen");
  await expect(dlg.getByTestId("add-create")).toBeEnabled();
});
