import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type M = {
  center: { enabled: boolean };
  namedAgents: Record<string, unknown>[] | null;
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  agentsV2: boolean;
  agents112: boolean;
  agentsModel: boolean;
  agentDelete: boolean;
  deleteRunning: string[];
  deleteDiffer: boolean;
  deleteCountDiffer: boolean;
  agentOpDelayMs: number;
  failNextAgentOp: string | null;
};
const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const ops = (page: Page) => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.namedAgentOps.filter((o) => o.op === "DeleteNamedAgentWithHandover"));

test.use({ seed: boardSeed });

const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const CLAUDE = { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0" };
const CODEX = { ...base, id: "codex", name: "codex", kind: "codex" };
const WORK = { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 };

async function open(page: Page, named: Record<string, unknown>[], estimate = true) {
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.agentsV2 = true; m.agents112 = true; m.agentsModel = true; m.agentDelete = a.est; m.namedAgents = structuredClone(a.named); }, { named, est: estimate });
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}
async function remove(page: Page, sec: ReturnType<Page["getByTestId"]>, name: string) {
  await sec.getByTestId(`named-agent-row-${name}`).getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "外す" }).click();
  return sec.getByTestId("named-agent-remove-confirm");
}

test("remove: 0 sessions, 1 session, running, last agent", async ({ page }) => {
  const sec = await open(page, [CLAUDE, CODEX, WORK]);
  let c = await remove(page, sec, "codex");
  await expect(c).toContainText("使っているセッションはありません");
  await c.getByTestId("named-agent-remove-cancel").click();
  c = await remove(page, sec, "work");
  await expect(c).toContainText("移行先: claude");
  await expect(c).toContainText("移るセッション: 1 件");
  await c.getByTestId("named-agent-remove-cancel").click();
  await mock(page, (m) => { m.deleteRunning = ["pm-a"]; });
  c = await remove(page, sec, "work");
  await expect(c).toContainText("実行中で、後から移るセッション: 1 件");
  await c.getByTestId("named-agent-remove-ok").click();
  await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
});

test("remove: the last agent warns that the sessions stop", async ({ page }) => {
  const sec = await open(page, [WORK]);
  const c = await remove(page, sec, "work");
  await expect(c).toContainText("セッションは止まり、次にエージェントを追加するまで起動できません");
  await expect(c).toContainText("使っているセッション: 1 件");
  await expect(c).not.toContainText("移るセッション");
});

test("remove: a failure shows the reason; a double press sends once; a change asks again", async ({ page }) => {
  const sec = await open(page, [CLAUDE, CODEX, { ...WORK, sessions: ["pm-a", "pm-b"], sessionCount: 2 }]);
  await mock(page, (m) => { m.failNextAgentOp = "移せなかった: 理由X"; });
  let c = await remove(page, sec, "codex");
  await c.getByTestId("named-agent-remove-ok").click();
  await expect(c.getByTestId("named-agent-remove-error")).toContainText("理由X");
  await expect(sec.getByTestId("named-agent-row-codex")).toBeVisible();
  await mock(page, (m) => { m.agentOpDelayMs = 400; });
  await c.getByTestId("named-agent-remove-ok").dblclick({ force: true });
  await expect(sec.getByTestId("named-agent-row-codex")).toHaveCount(0);
  expect((await ops(page)).length).toBe(2);
  await mock(page, (m) => { m.deleteDiffer = true; m.agentOpDelayMs = 0; });
  c = await remove(page, sec, "work");
  await c.getByTestId("named-agent-remove-ok").click();
  await expect(c.getByTestId("named-agent-remove-note")).toContainText("まだ外していません");
  await expect(c).toContainText("モデル changed-model");
  await expect(sec.getByTestId("named-agent-row-work")).toBeVisible();
  await c.getByTestId("named-agent-remove-ok").click();
  await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
});

test("remove: only the counts changed, it is removed and the actual counts are shown", async ({ page }) => {
  const sec = await open(page, [CLAUDE, CODEX, { ...WORK, sessions: ["pm-a", "pm-b"], sessionCount: 2 }]);
  await mock(page, (m) => { m.deleteCountDiffer = true; });
  const c = await remove(page, sec, "work");
  await expect(c).toContainText("移るセッション: 2 件");
  await c.getByTestId("named-agent-remove-ok").click();
  await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-remove-result")).toContainText("1 件のセッションを移しました");
  await expect(sec.getByTestId("named-agent-remove-result")).toContainText("確かめた時より 1 件少なく移りました");
});

test("remove: an older center keeps the old removal and its refusal", async ({ page }) => {
  const sec = await open(page, [CLAUDE, CODEX, WORK], false);
  const c = await remove(page, sec, "work");
  await expect(c).not.toContainText("移行先");
  await c.getByTestId("named-agent-remove-ok").click();
  await expect(c.getByTestId("named-agent-remove-error")).toContainText("pm-a");
  expect((await ops(page)).length).toBe(0);
});

for (const [label, size] of [["390", { width: 390, height: 780 }], ["320", { width: 320, height: 640 }]] as const) {
  test(`${label}: the removal confirmation can be scrolled to its end and answered`, async ({ page }) => {
    await page.setViewportSize(size);
    const sec = await open(page, [CLAUDE, CODEX, { ...WORK, sessions: ["pm-a", "pm-b"], sessionCount: 2 }]);
    const c = await remove(page, sec, "work");
    await expect(c).toContainText("移るセッション: 2 件");
    const ok = c.getByTestId("named-agent-remove-ok");
    // under the list: it comes into view by itself
    await expect(ok).toBeInViewport({ ratio: 0.9 });
    const box = (await ok.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    await ok.click();
    await expect(sec.getByTestId("named-agent-row-work")).toHaveCount(0);
  });
}
