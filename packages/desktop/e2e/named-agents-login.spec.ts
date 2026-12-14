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
  agentLoginSupported: boolean;
  agentLogin: Record<string, unknown> | null;
  agentLoginRefuse: string | null;
  agentLoginPollFail: boolean;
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
  await page.clock.install(); // W73 L5: 「やり直す」 waits 10 s from the start; the tests move the clock
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.agentLoginSupported = (a as { login?: boolean }[]).every((x) => x.login !== false); m.namedAgents = structuredClone(a) as Record<string, unknown>[]; }, named);
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}


const OLD = AGENTS.map((a) => ({ ...a, login: false }));
const loginOps = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => /AgentLogin/.test(o.op) && o.op !== "AgentLoginAttempt");
const setState = (page: Page, s: Record<string, unknown>, login?: string) =>
  mock(page, (m, a) => {
    Object.assign(m.agentLogin!, a.s);
    if (a.login) for (const x of m.namedAgents!) if (x.id === m.agentLogin!.agentId) x.login = a.login;
  }, { s, login });

test("(a) add: save and log in → URL and code → send → verifying → logged in → the list says so", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-add").click();
  await sec.getByTestId("named-agent-name").fill("w2");
  await expect(sec.getByTestId("named-agent-save")).toHaveText("保存してログイン");
  await expect(sec.getByTestId("named-agent-save-only")).toBeVisible();
  await sec.getByTestId("named-agent-save").click();
  const panel = sec.getByTestId("agent-login");
  await expect(sec.getByTestId("named-agent-form")).toHaveCount(0);
  await expect(panel.getByTestId("agent-login-url")).toHaveText("https://login.example.invalid/oauth?x=1");
  await expect(panel.getByTestId("agent-login-remaining")).toContainText(/残り (10:00|9:5\d)/);
  await panel.getByTestId("agent-login-code").fill("good-code");
  await panel.getByTestId("agent-login-submit").click();
  await expect(panel.getByTestId("agent-login-state")).toHaveText("確かめている…");
  await setState(page, { state: "SUCCEEDED" }, "OK");
  await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできた");
  await expect(sec.getByTestId("named-agent-row-w2").getByTestId("named-agent-row-login")).toContainText("済み");
  const ops = await loginOps(page);
  expect(ops.map((o) => o.op)).toEqual(["StartAgentLogin", "SubmitAgentLoginCode"]);
  expect(ops[0].vars).toEqual({ agentId: "a3" });
  expect(ops[1].vars.code).toBe("good-code");
});

test("(b) codex: URL and the device code, no input; SUCCEEDED by the poll", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex", isDefault: false }]);
  await sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  const panel = sec.getByTestId("agent-login");
  await expect(panel.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
  await expect(panel.getByTestId("agent-login-url")).toBeVisible();
  await expect(panel.getByTestId("agent-login-code")).toHaveCount(0);
  await setState(page, { state: "SUCCEEDED" }, "OK");
  await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできた");
});

test("(c) a wrong code, a timeout and cancel show the reason and retry", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  const panel = sec.getByTestId("agent-login");
  await panel.getByTestId("agent-login-code").fill("bad");
  await panel.getByTestId("agent-login-submit").click();
  await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできなかった: コードが違う");
  await page.clock.fastForward(10_000);
  await panel.getByTestId("agent-login-retry").click();
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  await setState(page, { state: "TIMEOUT", reason: "10 分を過ぎた" });
  await expect(panel.getByTestId("agent-login-state")).toHaveText("時間切れ: 10 分を過ぎた");
  await page.clock.fastForward(10_000);
  await panel.getByTestId("agent-login-retry").click();
  await panel.getByTestId("agent-login-cancel").click();
  await expect(panel.getByTestId("agent-login-state")).toHaveText("やめた: やめた");
  await expect(panel.getByTestId("agent-login-retry")).toBeVisible();
});

test("(d) the menu: log in / log in again / check; none on the defaults", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "ok", kind: "claude", isDefault: false, login: "OK" }]);
  await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-menu")).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login")).not.toHaveAttribute("title", /.+/);
  await sec.getByTestId("named-agent-row-ok").getByTestId("named-agent-row-menu").click();
  await expect(page.getByRole("menuitem", { name: "ログインし直す" })).toBeVisible();
  await page.getByRole("menuitem", { name: "ログインを確かめる" }).click();
  await expect(sec.getByTestId("named-agent-row-ok").getByTestId("named-agent-login-note")).toHaveText("ログイン: 済み");
  expect((await loginOps(page)).map((o) => [o.op, o.vars.agentId])).toEqual([["CheckAgentLogin", "a3"]]);
});

test("(e) the center's refusal (the 10 s interval) is shown", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m) => { m.agentLoginRefuse = "同じ agent の login は 10 秒に 1 回まで"; });
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  await expect(sec.getByTestId("agent-login-error")).toHaveText("同じ agent の login は 10 秒に 1 回まで");
  await expect(sec.getByTestId("agent-login-retry")).toBeVisible();
});

test("(e1) W73: the start's rate limit is shown", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m) => { m.agentLoginRefuse = "ログインの開始が多すぎる。少し待ってからやり直す"; });
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  await expect(sec.getByTestId("agent-login-error")).toHaveText("ログインの開始が多すぎる。少し待ってからやり直す");
  await expect(sec.getByTestId("agent-login-retry")).toBeVisible();
});

test("(e2) W73: the 50-agent limit is shown on the add", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-add").click();
  await sec.getByTestId("named-agent-name").fill("over-limit");
  await sec.getByTestId("named-agent-save-only").click();
  await expect(sec.getByTestId("named-agent-add-error")).toHaveText("名前つきの agent は 50 個までしか作れない。使わない agent を外してから作る");
});

test("(e3) W73: claude without a URL shows retry (disabled for 10 s from the start, 「あと n 秒」) and still takes a code", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  const panel = sec.getByTestId("agent-login");
  await expect(panel.getByTestId("agent-login-url")).toBeVisible();
  await setState(page, { loginUrl: null });
  await expect(panel.getByTestId("agent-login-state")).toHaveText("認証の URL を取れなかった。やり直すか、別の画面で開いた認証のコードを貼る");
  await expect(panel.getByTestId("agent-login-url")).toHaveCount(0);
  const retry = panel.getByTestId("agent-login-retry");
  await expect(retry).toBeDisabled();
  await expect(panel.getByTestId("agent-login-retry-wait")).toHaveText(/^あと \d+ 秒$/);
  await page.clock.fastForward(10_000);
  await expect(retry).toBeEnabled();
  await expect(panel.getByTestId("agent-login-retry-wait")).toHaveCount(0);
  await panel.getByTestId("agent-login-code").fill("other-code");
  await panel.getByTestId("agent-login-submit").click();
  await expect(panel.getByTestId("agent-login-state")).toHaveText("確かめている…");
});

test("(f) an older center: no login buttons, the save is as before", async ({ page }) => {
  const sec = await openSettings(page, OLD);
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await expect(page.getByRole("menuitem", { name: "変更" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /ログイン/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await sec.getByTestId("named-agent-add").click();
  await expect(sec.getByTestId("named-agent-save")).toHaveText("保存");
  await expect(sec.getByTestId("named-agent-save-only")).toHaveCount(0);
});

const polls = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => o.op === "AgentLoginAttempt").length;
const leave = (page: Page) => page.getByTestId("center-tabs").getByRole("tab").first().click();

const cancelCount = async (page: Page) => (await loginOps(page)).filter((o) => o.op === "CancelAgentLogin").length;
const attempt = (page: Page) => read(page, "agentLogin") as Promise<Record<string, unknown>>;
async function openRowLogin(page: Page, sec: ReturnType<Page["getByTestId"]>, row: string) {
  await sec.getByTestId(`named-agent-row-${row}`).getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  return sec.getByTestId("agent-login");
}

test("(g) W75: a tab switch does not cancel; back, the same attempt goes on. The card's 「ログイン」 and 「やめる」 cancel claude's WAITING_CODE once each; codex's WAITING_DEVICE is left", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex", isDefault: false }]);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  const first = (await attempt(page)).attemptId;
  const url = await panel.getByTestId("agent-login-url").textContent();
  await leave(page);
  await page.waitForTimeout(500);
  expect(await cancelCount(page)).toBe(0);
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const back = await openRowLogin(page, sec, "work");
  await expect(back.getByTestId("agent-login-url")).toHaveText(url!);
  expect((await attempt(page)).attemptId).toBe(first);
  expect((await attempt(page)).state).toBe("WAITING_CODE");
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  await expect(sec.getByTestId("agent-login")).toHaveCount(0);
  await expect.poll(() => cancelCount(page)).toBe(1);
  await page.clock.fastForward(11_000);
  const p3 = await openRowLogin(page, sec, "work");
  await expect(p3.getByTestId("agent-login-code")).toBeVisible();
  await p3.getByTestId("agent-login-cancel").click();
  await expect.poll(() => cancelCount(page)).toBe(2);
  await p3.getByTestId("agent-login-close").click();
  const p2 = await openRowLogin(page, sec, "cx");
  await expect(p2.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
  await sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  await expect(sec.getByTestId("agent-login")).toHaveCount(0);
  await leave(page);
  await page.waitForTimeout(500);
  expect(await cancelCount(page)).toBe(2);
});

test("(g2) W75: closing the whole settings dialog (×) cancels claude's WAITING_CODE once", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: /^(Close|閉じる)$/ }).click();
  await expect(page.getByTestId("center-tabs")).toHaveCount(0);
  await expect.poll(() => cancelCount(page)).toBe(1);
});

test("(h) W72 M2: 3 failed polls say the center is unreachable, a success clears it; a null attempt offers retry and stops polling", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  const panel = sec.getByTestId("agent-login");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  await mock(page, (m) => { m.agentLoginPollFail = true; });
  await expect(panel.getByTestId("agent-login-unreachable")).toHaveText("center に繋がらない（再試行している）", { timeout: 10_000 });
  await mock(page, (m) => { m.agentLoginPollFail = false; });
  await expect(panel.getByTestId("agent-login-unreachable")).toHaveCount(0, { timeout: 5_000 });
  await mock(page, (m) => { m.agentLogin = null; });
  await expect(panel.getByTestId("agent-login-lost")).toHaveText("ログインの状態が分からなくなった。やり直す", { timeout: 5_000 });
  await expect(panel.getByTestId("agent-login-retry")).toBeVisible();
  const n = await polls(page);
  await page.waitForTimeout(3_500);
  expect(await polls(page)).toBe(n);
});

test("(i) W72 M3: after the panel is closed, no more AgentLoginAttempt polls for 4 s", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex", isDefault: false }]);
  await sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "ログイン", exact: true }).click();
  await expect(sec.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
  await expect.poll(() => polls(page), { timeout: 5_000 }).toBeGreaterThan(0);
  await leave(page);
  await page.waitForTimeout(300);
  const n = await polls(page);
  await page.waitForTimeout(4_000);
  expect(await polls(page)).toBe(n);
});

test("(j) W72 L4: a named agent not logged in has the login button on the card; none when logged in, on the defaults, or on an older center", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "ok", kind: "claude", isDefault: false, login: "OK" }, { ...base, id: "a4", name: "no", kind: "codex", isDefault: false, login: "NONE" }]);
  await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login-button")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-no").getByTestId("named-agent-row-login-button")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-ok").getByTestId("named-agent-row-login-button")).toHaveCount(0);
  await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-login-button")).toHaveCount(0);
  await sec.getByTestId("named-agent-row-no").getByTestId("named-agent-row-login-button").click();
  await expect(sec.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
});

test("(k) W72 L4: an older center has no login button on the card", async ({ page }) => {
  const sec = await openSettings(page, OLD);
  await expect(sec.getByTestId("named-agent-row-work")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-login-button")).toHaveCount(0);
});

test("(m1-i) W76: changing another named agent keeps the open login panel and does not cancel", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex", isDefault: false }]);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  const first = (await attempt(page)).attemptId;
  const url = await panel.getByTestId("agent-login-url").textContent();
  await sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: "変更" }).click();
  await sec.getByTestId("named-agent-edit-name").fill("cx2");
  await sec.getByTestId("named-agent-edit-save").click();
  await expect(sec.getByTestId("named-agent-row-cx2")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-work").getByTestId("agent-login-code")).toBeVisible();
  await expect(sec.getByTestId("agent-login-url")).toHaveText(url!);
  expect((await attempt(page)).attemptId).toBe(first);
  await page.waitForTimeout(300);
  expect(await cancelCount(page)).toBe(0);
});

test("(m1-ii) W76: 「ログイン中（続きを開く）」 on an IN_PROGRESS card goes on with the same attempt", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  const first = (await attempt(page)).attemptId;
  const url = await panel.getByTestId("agent-login-url").textContent();
  await leave(page);
  await mock(page, (m) => { for (const x of m.namedAgents!) if (x.id === "a2") x.login = "IN_PROGRESS"; });
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント" }).click();
  const resume = sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login-resume");
  await expect(resume).toHaveText("ログイン中（続きを開く）");
  await resume.click();
  await expect(sec.getByTestId("agent-login-url")).toHaveText(url!);
  await expect(sec.getByTestId("agent-login-code")).toBeVisible();
  expect((await attempt(page)).attemptId).toBe(first);
  expect((await attempt(page)).state).toBe("WAITING_CODE");
  expect(await cancelCount(page)).toBe(0);
});
