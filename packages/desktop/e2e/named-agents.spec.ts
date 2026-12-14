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
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const read = <K extends keyof M>(page: Page, k: K) => page.evaluate((key) => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__[key], k) as Promise<M[K]>;

const base = { path: null, version: null, versionReason: null, warning: null, login: "UNKNOWN", sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", isDefault: true, version: "2.0.0" },
  { ...base, id: "codex", name: "codex", kind: "codex", isDefault: true },
  { ...base, id: "a2", name: "work", kind: "claude", isDefault: false, path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 },
];
const BOTH = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } },
];

test.use({ seed: boardSeed });

async function openSettings(page: Page, named: unknown = AGENTS) {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.namedAgents = structuredClone(a) as Record<string, unknown>[]; }, named);
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

test("(a) the list: the 2 defaults (marked, no menu) and a named one", async ({ page }) => {
  const sec = await openSettings(page);
  await expect(sec.locator("li")).toHaveCount(3);
  const claude = sec.getByTestId("named-agent-row-claude");
  await expect(claude.getByTestId("named-agent-row-default")).toBeVisible();
  await expect(claude.getByTestId("named-agent-row-path")).toHaveText("既定 · 2.0.0");
  await expect(claude.getByTestId("named-agent-row-login")).toContainText("未確認");
  await expect(claude.getByTestId("named-agent-row-menu")).toHaveCount(0);
  const work = sec.getByTestId("named-agent-row-work");
  await expect(work.getByTestId("named-agent-row-kind")).toHaveText("Claude");
  await expect(work.getByTestId("named-agent-row-path")).toHaveText("/opt/claude · 2.1.0");
  await expect(work.getByTestId("named-agent-row-sessions")).toHaveText("session 1");
});

test("(b)(c) add: name → kind → path → check → save; the center's refusals are shown at the form", async ({ page }) => {
  const sec = await openSettings(page);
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
  const ops = await read(page, "namedAgentOps");
  expect(ops.filter((o) => o.op === "CreateNamedAgent").at(-1)!.vars).toEqual({ name: "cx", kind: "codex", path: "/x/codex" });
  expect(ops.filter((o) => o.op === "CheckAgentExecutable").at(-1)!.vars).toEqual({ kind: "codex", path: "/x/codex" });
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

test("(e) the add dialog: a named agent sends its agentId; a default one creates as before", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.namedAgents = structuredClone(a.named) as Record<string, unknown>[]; m.centerAgents = structuredClone(a.both) as Record<string, unknown>[]; }, { named: AGENTS, both: BOTH });
  await page.getByTestId("open-add-session").click();
  let dlg = page.getByTestId("add-dialog");
  const pick = dlg.getByTestId("add-named-agent");
  await expect(pick.getByText("work（Claude）")).toBeVisible();
  await expect(dlg.getByTestId("add-agent")).toHaveCount(0);
  await pick.getByText("work（Claude）").click();
  await dlg.getByTestId("add-name").fill("pm-named");
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect((await read(page, "createAgentIds")).at(-1)).toBe("a2");

  await page.getByTestId("open-add-session").click();
  dlg = page.getByTestId("add-dialog");
  await dlg.getByTestId("add-named-agent").getByText("Claude（既定）").click();
  await dlg.getByTestId("add-name").fill("pm-plain");
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect((await read(page, "createAgentIds")).at(-1)).toBeUndefined();
  expect((await read(page, "createRequests")).at(-1)).toEqual({ agent: undefined, documentHasAgent: false });
});

test("(f) an older center (no namedAgents): the add dialog keeps the kinds; the settings tab says so", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m, a) => { m.namedAgents = null; m.centerAgents = structuredClone(a) as Record<string, unknown>[]; }, BOTH);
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
    await sec.getByTestId("named-agent-name").fill("p1");
    await sec.getByTestId("named-agent-save").click();
    await expect(sec.getByTestId("named-agent-row-p1")).toBeVisible();
    const box = await sec.getByTestId("named-agent-row-p1").boundingBox();
    expect(box!.width).toBeLessThanOrEqual(390);
  });
});
