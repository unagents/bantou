import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type M = {
  center: { enabled: boolean };
  centerReachable: boolean;
  agentsV2: boolean;
  agentLoginSupported: boolean;
  namedAgentsDelayMs: number;
  namedAgents: Record<string, unknown>[] | null;
  createAgentIds: unknown[];
  centerAgents: Record<string, unknown>[];
  centerNamedAgentChanged: (id: string, removed?: boolean) => void;
  centerSessionsChanged: (reason: string, name: string) => void;
};
/** A reload throws the in-page mock away, so the state goes in as an init script (runs after the mock bundle, before the app). */
const seedNamed = (page: Page, named: Record<string, unknown>[] | null, more: Partial<M> = {}) =>
  page.addInitScript(([n, x]) => {
    const m = (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__;
    Object.assign(m, { agentsV2: true, agentLoginSupported: true, namedAgents: n }, x);
    m.center.enabled = true;
  }, [named, more] as const);
const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);

const kind = (id: string, label: string) => ({ id, label, available: true, reason: null, capabilities: { label, remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } });
const BOTH = [kind("claude", "Claude"), kind("codex", "Codex")];
const agent = (id: string, name: string, kind = "claude", more = {}) => ({ path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, id, name, kind, ...more });

test("U1 first run: 0 agents opens the wizard; left at the login, the agent is in the list as 「ログインが必要」 and goes on from there", async ({ page }) => {
  await seedNamed(page, []);
  await page.goto("/");
  const wiz = page.getByTestId("add-agent-wizard");
  await expect(wiz).toBeVisible();
  await expect(wiz).toHaveAttribute("data-step", "kind");
  await page.getByTestId("wizard-next").click();
  await expect(page.getByTestId("wizard-name")).toHaveValue("claude");
  await page.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "login");
  // a browser login waiting for its code is cancelled when the wizard is closed, so it does not stay 「ログイン中」
  await wiz.getByTestId("agent-login-method-browser").click();
  await expect(wiz.getByTestId("agent-login-code")).toBeVisible();
  await page.getByTestId("wizard-close-login").click();
  await expect(wiz).toHaveCount(0);
  await expect(page.getByTestId("first-run-note")).toHaveCount(0);
  await expect(page.getByTestId("open-add-session")).toBeEnabled();
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const row = page.getByTestId("named-agent-row-claude");
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログインが必要: ログインしていない");
  await row.getByTestId("named-agent-row-login-button").click();
  await row.getByTestId("agent-login-method-paste").click();
  await row.getByTestId("agent-credential-input").fill("sk-ant-oat01-" + "e2eFAKE".repeat(6));
  await row.getByTestId("agent-credential-submit").click();
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
});

test("U1 first run: kind → name → paste → done, then a session is added with that one agent chosen", async ({ page }) => {
  await seedNamed(page, [], { centerAgents: BOTH });
  await page.goto("/");
  const wiz = page.getByTestId("add-agent-wizard");
  await wiz.getByTestId("wizard-kind-codex").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-name")).toHaveValue("codex");
  await wiz.getByTestId("wizard-save").click();
  await wiz.getByTestId("agent-login-method-paste").click();
  await expect(wiz.getByTestId("agent-credential-help")).toContainText("API key は API の課金になる");
  await wiz.getByTestId("agent-credential-input").fill("sk-" + "e2eFAKE".repeat(5));
  await wiz.getByTestId("agent-credential-submit").click();
  await expect(wiz.getByTestId("wizard-done")).toBeVisible();
  await wiz.getByTestId("wizard-close").click();
  await expect(wiz).toHaveCount(0);
  await page.getByTestId("open-add-session").click();
  const dlg = page.getByTestId("add-dialog");
  await dlg.getByTestId("add-name").fill("pm-first");
  await expect(dlg.getByTestId("add-agent-block")).toHaveCount(0);
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.createAgentIds)).toEqual(["a0"]);
});

test("U1 first run: closed at the first step: a note, and adding a session is off with the reason; it does not open again by itself", async ({ page }) => {
  await seedNamed(page, []);
  await page.goto("/");
  await page.getByTestId("wizard-cancel").click();
  await expect(page.getByTestId("first-run-note")).toBeVisible();
  await expect(page.getByTestId("open-add-session")).toBeDisabled();
  // the list is read again (the stream reopened, a session came): the closed wizard stays closed
  await mock(page, (m) => { m.centerSessionsChanged("changed", ""); m.centerSessionsChanged("created", "x"); });
  await page.waitForTimeout(500);
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await expect(page.getByTestId("first-run-note")).toBeVisible();
  // another screen adds an agent: the note goes away and a session can be added
  await mock(page, (m, a) => { m.namedAgents!.push(a); m.centerNamedAgentChanged("a9"); }, agent("a9", "other"));
  await expect(page.getByTestId("first-run-note")).toHaveCount(0);
  await expect(page.getByTestId("open-add-session")).toBeEnabled();
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
});

test("U1 first run: the center answers later than the screen (it is starting): nothing until it does, then the wizard", async ({ page }) => {
  await seedNamed(page, [], { centerReachable: false });
  await page.goto("/");
  await expect(page.getByTestId("main-board").or(page.getByTestId("pane-row")).first()).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await expect(page.getByTestId("first-run-note")).toHaveCount(0);
  await mock(page, (m) => { m.centerReachable = true; });
  await expect(page.getByTestId("add-agent-wizard")).toBeVisible();
});

test("U1: an old center (no namedAgents), and one with agents, show no first-run screen; agents removed later only leave the note", async ({ page }) => {
  await seedNamed(page, null, { agentsV2: false });
  await page.goto("/");
  await expect(page.getByTestId("pane-row")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await expect(page.getByTestId("first-run-note")).toHaveCount(0);
  await seedNamed(page, [agent("a1", "one")]);
  await page.goto("/");
  await expect(page.getByTestId("pane-row")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await mock(page, (m) => { m.namedAgents = []; m.centerSessionsChanged("changed", ""); });
  await expect(page.getByTestId("first-run-note")).toBeVisible();
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
});

test("add a session with 2 or more agents: none is chosen, and the dialog says why it cannot be created yet", async ({ page }) => {
  await seedNamed(page, [agent("claude", "claude"), agent("a2", "work"), agent("a3", "cx", "codex", { login: "NONE" })]);
  await page.goto("/");
  await page.getByTestId("open-add-session").click();
  const dlg = page.getByTestId("add-dialog");
  await expect(dlg.getByTestId("add-agent-block")).toHaveText("エージェントを選ぶと作成できる");
  await dlg.getByTestId("add-name").fill("pm-two");
  await expect(dlg.getByTestId("add-create")).toBeDisabled();
  await expect(dlg.getByTestId("add-named-agent")).toContainText("ログインが必要（center の設定 → エージェント）");
  await dlg.getByTestId("add-named-agent").getByText("work（Claude）").click();
  await expect(dlg.getByTestId("add-agent-block")).toHaveCount(0);
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.createAgentIds)).toEqual(["a2"]);
});

test("add a session: Enter before the agents are read is not lost (one agent: created once they are; two: the choice is asked)", async ({ page }) => {
  for (const [agents, created] of [[[agent("a1", "one")], ["a1"]], [[agent("a1", "one"), agent("a2", "two")], []]] as const) {
    await seedNamed(page, [...agents], { namedAgentsDelayMs: 1000 });
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await dlg.getByTestId("add-name").evaluate((el) => {
      (el as HTMLInputElement).value = "pm-fast";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    if (created.length) await expect(dlg).toBeHidden();
    else await expect(dlg.getByTestId("add-agent-block")).toHaveText("エージェントを選ぶと作成できる");
    expect(await page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.createAgentIds)).toEqual(created);
  }
});
