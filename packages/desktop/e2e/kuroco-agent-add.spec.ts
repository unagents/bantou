import type { Page } from "@playwright/test";

import { resolve } from "node:path";

import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

// #237: a registered Kuroco agent in the add-agent screen. The center is the mock: `kurocoRegistered` (the registered agents),
// `kurocoAuthStates` (#143's `kurocoAgentAuth`) and `CreateKurocoAgent` with the center's own auth gate (#238).
// The Host has no entry for Kuroco's auth App yet, so an agent that needs auth is refused here (no row).
type Registered = { agentName: string; models: { id: string; label: string }[]; defaultModelId: string | null };
type M = {
  center: { enabled: boolean };
  agentsV2: boolean;
  namedAgents: Record<string, unknown>[] | null;
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  kurocoRegistered: Registered[] | null;
  kurocoAuthStates: Record<string, string>;
  kurocoAgents: { name: string; agentName: string; modelKey: string | null }[];
  kurocoCreateCalls: Record<string, unknown>[];
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const read = <K extends keyof M>(page: Page, k: K) => page.evaluate((key) => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__[key], k) as Promise<M[K]>;

const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [{ ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", loginHome: "TERMINAL" }];
const MODELS = [{ id: "m1", label: "model-one" }, { id: "m2", label: "model-two" }];
const REGISTERED: Registered[] = [
  { agentName: "free", models: MODELS, defaultModelId: "m2" },
  { agentName: "signed-in", models: MODELS, defaultModelId: "m2" },
  { agentName: "needs-login", models: MODELS, defaultModelId: "m2" },
  { agentName: "legacy", models: MODELS, defaultModelId: "m2" },
];
const STATES = { free: "NOT_REQUIRED", "signed-in": "AUTHENTICATED", "needs-login": "UNCONFIGURED", legacy: "UNSUPPORTED" };

test.use({ seed: boardSeed });

/** Settings → エージェント → 追加, with the registered agents (null: a center that cannot tell them). */
async function openWizard(page: Page, registered: Registered[] | null = REGISTERED) {
  await page.goto("/");
  await mock(page, (m, a) => {
    m.center.enabled = true;
    m.agentsV2 = true;
    m.namedAgents = structuredClone(a.agents) as Record<string, unknown>[];
    m.kurocoRegistered = a.registered;
    m.kurocoAuthStates = a.states;
  }, { agents: AGENTS, registered, states: STATES });
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  await page.getByTestId("named-agents").getByTestId("named-agent-add").click();
  const wiz = page.getByTestId("add-agent-wizard");
  await expect(wiz).toBeVisible();
  return wiz;
}

test("a center that cannot tell the registered agents: the kind step is as it was (no candidates)", async ({ page }) => {
  const wiz = await openWizard(page, null);
  await expect(wiz.getByTestId("wizard-kind-claude")).toBeVisible();
  await expect(wiz.getByTestId("wizard-kuroco-agents")).toHaveCount(0);
});

test("no auth needed: picked → name and model → saved, with the model chosen; no named-agent row is made", async ({ page }) => {
  const wiz = await openWizard(page);
  await expect(wiz.getByTestId("wizard-kuroco-agents").locator("button")).toHaveCount(4);
  await page.screenshot({ path: resolve(SHOT_DIR, "kuroco-add-kind.png") });
  await wiz.getByTestId("wizard-kuroco-free").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz).toHaveAttribute("data-step", "name");
  await expect(wiz.getByTestId("wizard-kuroco-picked")).toContainText("free");
  await expect(wiz.getByTestId("wizard-name")).toHaveValue("free");
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-tone", "ok");
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveText("認証は要りません");
  await page.screenshot({ path: resolve(SHOT_DIR, "kuroco-add-name.png") });
  await wiz.getByTestId("wizard-name").fill("My Free");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz.getByTestId("wizard-done")).toHaveText("「My Free」を追加できた");
  expect(await read(page, "kurocoCreateCalls")).toEqual([{ name: "My Free", agentName: "free", modelKey: "m2" }]);
  expect((await read(page, "kurocoAgents")).map((a) => a.name)).toEqual(["My Free"]);
  expect((await read(page, "namedAgentOps")).filter((o) => o.op === "CreateNamedAgent")).toEqual([]);
});

test("authenticated: saved without an auth screen", async ({ page }) => {
  const wiz = await openWizard(page);
  await wiz.getByTestId("wizard-kuroco-signed-in").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-state", "AUTHENTICATED");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz.getByTestId("wizard-done")).toBeVisible();
  expect((await read(page, "kurocoAgents")).map((a) => a.agentName)).toEqual(["signed-in"]);
});

test("needs auth, and this Host cannot show the auth App: refused with its line, the save is not sent, no row", async ({ page }) => {
  const wiz = await openWizard(page);
  await wiz.getByTestId("wizard-kuroco-needs-login").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-tone", "needed");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz.getByTestId("wizard-error")).toHaveText("この画面では認証の画面を出せません");
  await page.screenshot({ path: resolve(SHOT_DIR, "kuroco-add-refused.png") });
  await expect(wiz).toHaveAttribute("data-step", "name");
  expect(await read(page, "kurocoCreateCalls")).toEqual([]);
  expect(await read(page, "kurocoAgents")).toEqual([]);
});

test("unsupported (no auth declared): the add button is off, and it is not said to need no auth", async ({ page }) => {
  const wiz = await openWizard(page);
  await wiz.getByTestId("wizard-kuroco-legacy").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-tone", "blocked");
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toContainText("未対応");
  await expect(wiz.getByTestId("wizard-save")).toBeDisabled();
  expect(await read(page, "kurocoCreateCalls")).toEqual([]);
});

test("the center refuses the save (the state changed after it was shown): its line is shown, no row", async ({ page }) => {
  const wiz = await openWizard(page);
  await wiz.getByTestId("wizard-kuroco-signed-in").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-tone", "ok");
  // the gate's read still says authenticated; the center's own gate then says no
  await page.evaluate(() => {
    const m = (window as unknown as { __BANTOU_MOCK__: { graphqlOperationOrig?: unknown; kurocoAuthStates: Record<string, string>; kurocoCreateCalls: unknown[] } }).__BANTOU_MOCK__;
    const calls = m.kurocoCreateCalls;
    const push = calls.push.bind(calls);
    calls.push = (...a: unknown[]) => { m.kurocoAuthStates["signed-in"] = "EXPIRED"; return push(...a); };
  });
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz.getByTestId("wizard-error")).toHaveText("signed-in: 認証が済んでいない");
  expect(await read(page, "kurocoAgents")).toEqual([]);
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-state", "EXPIRED");
});

test("a built-in kind after a Kuroco pick: the built-in flow is as it was (the row is made at the save)", async ({ page }) => {
  const wiz = await openWizard(page);
  await wiz.getByTestId("wizard-kuroco-free").click();
  await wiz.getByTestId("wizard-kind-claude").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-kuroco-picked")).toHaveCount(0);
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveCount(0);
  await expect(wiz.getByTestId("wizard-name")).toHaveValue("claude-2");
});
