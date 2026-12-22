import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type M = {
  center: { enabled: boolean };
  namedAgents: Record<string, unknown>[] | null;
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  createAgentIds: unknown[];
  createRequests: { agent: unknown; documentHasAgent: boolean }[];
  centerAgents: Record<string, unknown>[];
  agentsV2: boolean;
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const read = <K extends keyof M>(page: Page, k: K) => page.evaluate((key) => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__[key], k) as Promise<M[K]>;

// 0.1.111: every agent is alike (no default ones)
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", loginHome: "TERMINAL" },
  { ...base, id: "codex", name: "codex", kind: "codex", loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 },
];
const BOTH = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } },
];

test.use({ seed: boardSeed });

async function openSettings(page: Page, named: unknown = AGENTS) {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.agentsV2 = true; m.namedAgents = structuredClone(a) as Record<string, unknown>[]; }, named);
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

test("(a) the list: every agent is shown alike (no mark of a default one, the same menu)", async ({ page }) => {
  const sec = await openSettings(page);
  await expect(sec.locator("li")).toHaveCount(3);
  const claude = sec.getByTestId("named-agent-row-claude");
  await expect(sec.getByTestId("named-agent-row-default")).toHaveCount(0);
  await expect(sec).not.toContainText("（既定）");
  await expect(claude.getByTestId("named-agent-row-path")).toHaveText("実行 file は既定の場所 · 2.0.0");
  await expect(claude.getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
  await expect(sec.getByTestId("named-agent-row-menu")).toHaveCount(3);
  const work = sec.getByTestId("named-agent-row-work");
  await expect(work.getByTestId("named-agent-row-kind")).toHaveText("Claude");
  await expect(work.getByTestId("named-agent-row-path")).toHaveText("/opt/claude · 2.1.0");
  await expect(work.getByTestId("named-agent-row-sessions")).toHaveText("session 1");
});

test("(b)(c) add: kind → path → check → name → save; a name in use and the center's refusal are shown", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m, a) => { m.centerAgents = structuredClone(a) as Record<string, unknown>[]; }, BOTH.map((k) => (k.id === "codex" ? { ...k, available: false, reason: "実行 file が見つからない" } : k)));
  await sec.getByTestId("named-agent-add").click();
  const wiz = page.getByTestId("add-agent-wizard");
  await wiz.getByTestId("wizard-kind-codex").click();
  // the executable is not found: how to install it and where it is are asked before going on
  await expect(wiz.getByTestId("wizard-missing")).toContainText("npm i -g @openai/codex");
  await expect(wiz.getByTestId("wizard-next")).toBeDisabled();
  await wiz.getByTestId("wizard-path").fill("/x/missing");
  await wiz.getByTestId("wizard-path-check").click();
  await expect(wiz.getByTestId("wizard-path-result")).toHaveText("実行 file が見つからない");
  await expect(wiz.getByTestId("wizard-next")).toBeDisabled();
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
  const ops = await read(page, "namedAgentOps");
  expect(ops.filter((o) => o.op === "CreateNamedAgent").at(-1)!.vars).toEqual({ name: "cx", kind: "codex", path: "/x/codex" });
  expect(ops.filter((o) => o.op === "CheckAgentExecutable").at(-1)!.vars).toEqual({ kind: "codex", path: "/x/codex" });
});

test("(c2) a kind without a login (JAI): it is among the kinds, the wizard ends at the save, and its row has no login button", async ({ page }) => {
  const jai = { id: "jai", label: "JAI", available: true, reason: null, capabilities: { label: "JAI", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" }, login: false };
  await page.goto("/");
  // the kinds are set before the settings open (the list reads which kinds have no login when it is shown)
  await mock(page, (m, a) => { m.center.enabled = true; m.agentsV2 = true; m.namedAgents = structuredClone(a.named) as Record<string, unknown>[]; m.centerAgents = structuredClone(a.kinds) as Record<string, unknown>[]; }, { named: AGENTS, kinds: [...BOTH, jai] });
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  await sec.getByTestId("named-agent-add").click();
  const wiz = page.getByTestId("add-agent-wizard");
  await wiz.getByTestId("wizard-kind-jai").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-name")).toHaveValue("jai");
  await wiz.getByTestId("wizard-name").fill("jai1");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "done");
  await expect(wiz.getByTestId("wizard-done")).toHaveText("「jai1」を追加できた");
  await wiz.getByTestId("wizard-close").click();
  await expect(wiz).toHaveCount(0);
  const row = sec.getByTestId("named-agent-row-jai1");
  await expect(row).toBeVisible();
  await expect(row.getByTestId("named-agent-row-kind")).toHaveText("JAI");
  await expect(row.getByTestId("named-agent-row-login-button")).toHaveCount(0);
  // the row does not read as a failed check
  await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログインは bantou では扱わない");
  // a kind with a login keeps its button
  await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login-button")).toBeVisible();
  const ops = await read(page, "namedAgentOps");
  expect(ops.filter((o) => o.op === "CreateNamedAgent").at(-1)!.vars).toMatchObject({ name: "jai1", kind: "jai" });
  expect(ops.some((o) => o.op === "StartAgentLogin")).toBe(false);
});

test("(d) change and remove; an agent in use cannot be removed (the center's reason)", async ({ page }) => {
  const sec = await openSettings(page);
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
  const w2 = sec.getByTestId("named-agent-row-work2");
  await expect(w2.getByTestId("named-agent-next-start")).toHaveText("次の起動から使う session: pm-a");
  const ops = await read(page, "namedAgentOps");
  expect(ops.at(-1)).toEqual({ op: "UpdateNamedAgent", vars: { id: "a2", name: "work2", path: "/opt/claude2", clearPath: null } });
  // a free one is removed after the confirmation
  await mock(page, (m) => { (m.namedAgents![2] as { sessions: string[] }).sessions = []; });
  await w2.getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "外す" }).click();
  await sec.getByTestId("named-agent-remove-ok").click();
  await expect(sec.getByTestId("named-agent-row-work2")).toHaveCount(0);
});

test("(e) the add dialog: the agents of the settings are the choices, and each one is sent by its id", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.agentsV2 = true; m.namedAgents = structuredClone(a.named) as Record<string, unknown>[]; m.centerAgents = structuredClone(a.both) as Record<string, unknown>[]; }, { named: AGENTS, both: BOTH });
  for (const [label, id, name] of [["work（Claude）", "a2", "pm-named"], ["claude（Claude）", "claude", "pm-plain"]] as const) {
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await expect(dlg.getByTestId("add-agent")).toHaveCount(0);
    await expect(dlg.getByTestId("add-named-agent")).not.toContainText("既定");
    await dlg.getByTestId("add-name").fill(name);
    await expect(dlg.getByTestId("add-create")).toBeDisabled(); // nothing is chosen for the user
    await dlg.getByTestId("add-named-agent").getByText(label).click();
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    expect((await read(page, "createAgentIds")).at(-1)).toBe(id);
  }
});

test("(f) an older center (no namedAgents): the add dialog keeps the kinds; the settings tab says so", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.agentsV2 = false; m.namedAgents = null; m.centerAgents = structuredClone(a) as Record<string, unknown>[]; }, BOTH);
  await page.getByTestId("open-add-session").click();
  const dlg = page.getByTestId("add-dialog");
  await expect(dlg.getByTestId("add-agent")).toBeVisible();
  await expect(dlg.getByTestId("add-named-agent")).toHaveCount(0);
});

test.describe("(g) phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the list is cards and the add flow works", async ({ page }) => {
    const sec = await openSettings(page);
    await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu")).toBeVisible();
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("wizard-name").fill("p1");
    await page.getByTestId("wizard-save").click();
    await page.getByTestId("wizard-close-login").click();
    await expect(sec.getByTestId("named-agent-row-p1")).toBeVisible();
    const box = await sec.getByTestId("named-agent-row-p1").boundingBox();
    expect(box!.width).toBeLessThanOrEqual(390);
  });
});
