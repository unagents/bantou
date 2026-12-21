import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// W67: logging a named agent in on the web (the same checks as the desktop's e2e/named-agents-login.spec.ts), at PC and phone width.
// 0.1.111: every agent is alike. claude and codex came from the terminal's login (TERMINAL), "work" has a login of its own.
const base = { path: null, version: null, versionReason: null, warning: null, login: "NONE", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "codex", name: "codex", kind: "codex", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 },
];
/** A center before the agent logins, with its two default agents. */
const OLD = AGENTS.map((a) => ({ ...a, isDefault: a.id !== "a2", login: "UNKNOWN" }));
const URL_ = "https://login.example.invalid/oauth?x=1&padding=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const loginOps = (stack: Stack) => stack.mutations.filter((m) => /AgentLogin/.test(m.name));

async function openSettings(page: Page, stack: Stack, named: Record<string, unknown>[] = AGENTS, center: { v2?: boolean; login?: boolean } = {}) {
  stack.setSessions(["alpha"]);
  stack.setAgentsV2(center.v2 ?? true);
  stack.setNamedAgents(named);
  stack.setAgentLoginSupported(center.login ?? true);
  stack.setAgentLoginRefuse(null);
  stack.setAgentLoginPollFail(false);
  await page.clock.install(); // W73 L5: 「やり直す」 waits 10 s from the start; the tests move the clock
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

type Scope = ReturnType<Page["getByTestId"]>;
const rowOf = (sec: Scope, name: string) => sec.getByTestId(`named-agent-row-${name}`);
async function menu(page: Page, sec: Scope, row: string, item: string) {
  await rowOf(sec, row).getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
/** The card's menu 「ログイン」, then the browser login (nothing is started before it is chosen). */
async function openLogin(page: Page, sec: Scope, row: string) {
  await menu(page, sec, row, "ログイン");
  await rowOf(sec, row).getByTestId("agent-login-method-browser").click();
  return sec.getByTestId("agent-login");
}

export function namedAgentsLoginTests() {
  test("agent login (a): save → the browser login → URL and code → send → verifying → logged in → the list says so", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    await sec.getByTestId("named-agent-add").click();
    const wiz = page.getByTestId("add-agent-wizard");
    await wiz.getByTestId("wizard-next").click();
    await wiz.getByTestId("wizard-name").fill("w2");
    await wiz.getByTestId("wizard-save").click();
    await wiz.getByTestId("agent-login-method-browser").click();
    const panel = wiz.getByTestId("agent-login");
    await expect(panel.getByTestId("agent-login-url")).toHaveText(URL_);
    await panel.getByTestId("agent-login-code").fill("good-code");
    await panel.getByTestId("agent-login-submit").click();
    await expect(panel.getByTestId("agent-login-state")).toHaveText("確かめている…");
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect(wiz.getByTestId("wizard-done")).toBeVisible();
    await wiz.getByTestId("wizard-close").click();
    await expect(rowOf(sec, "w2").getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
    const ops = loginOps(stack);
    expect(ops.map((o) => o.name)).toEqual(["startAgentLogin", "submitAgentLoginCode"]);
    expect(ops[1]!.variables.code).toBe("good-code");
  });

  test("agent login (b): codex shows the URL and the device code, no input", async ({ page, stack }) => {
    const sec = await openSettings(page, stack, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
    const panel = await openLogin(page, sec, "cx");
    await expect(panel.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
    await expect(panel.getByTestId("agent-login-url")).toBeVisible();
    await expect(panel.getByTestId("agent-login-code")).toHaveCount(0);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできた");
  });

  test("agent login (b2): the center still lists the state before the login for a moment; the list follows its check", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    stack.setAgent("a2", { loginStatus: "NEEDS_LOGIN", loginReason: "ログインしていない" });
    stack.patchAgentLogin({ state: "SUCCEEDED" });
    await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできた");
    await expect(rowOf(sec, "work").getByTestId("agent-login-close")).toHaveCount(1);
    await page.waitForTimeout(1_000);
    stack.setAgent("a2", { loginStatus: "SIGNED_IN", loginReason: null });
    await expect(rowOf(sec, "work").getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）", { timeout: 4_000 });
  });

  test("agent login (c): a wrong code, a timeout and cancel show the reason and retry", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await panel.getByTestId("agent-login-code").fill("bad");
    await panel.getByTestId("agent-login-submit").click();
    await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできなかった: コードが違う");
    await page.clock.fastForward(10_000);
    await panel.getByTestId("agent-login-retry").click();
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    stack.patchAgentLogin({ state: "TIMEOUT", reason: "10 分を過ぎた" });
    await expect(panel.getByTestId("agent-login-state")).toHaveText("時間切れ: 10 分を過ぎた");
    await page.clock.fastForward(10_000);
    await panel.getByTestId("agent-login-retry").click();
    await panel.getByTestId("agent-login-cancel").click();
    await expect(panel.getByTestId("agent-login-state")).toHaveText("やめた: やめた");
    await expect(panel.getByTestId("agent-login-retry")).toBeVisible();
  });

  test("agent login (d): the menu has log in / log in again / check, the same for every agent", async ({ page, stack }) => {
    const sec = await openSettings(page, stack, [...AGENTS, { ...base, id: "a3", name: "ok", kind: "claude", login: "OK" }]);
    await expect(sec.getByTestId("named-agent-row-menu")).toHaveCount(4);
    await expect(sec.getByTestId("named-agent-row-login-button")).toHaveText(["ログインし直す", "ログインし直す", "ログイン", "ログインし直す"]);
    await rowOf(sec, "claude").getByTestId("named-agent-row-menu").click();
    for (const item of ["ログインし直す", "確認し直す", "変更", "外す"]) await expect(page.getByRole("menuitem", { name: item, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await menu(page, sec, "ok", "確認し直す");
    await expect(rowOf(sec, "ok").getByTestId("named-agent-login-note")).toHaveText("確かめた。ログイン済み（操作は不要）");
    expect(loginOps(stack).map((o) => [o.name, o.variables.agentId])).toEqual([["checkAgentLogin", "a3"]]);
  });

  test("agent login (e): the center's refusal is shown", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    stack.setAgentLoginRefuse("同じ agent の login は 10 秒に 1 回まで");
    await openLogin(page, sec, "work");
    await expect(sec.getByTestId("agent-login-error")).toHaveText("同じ agent の login は 10 秒に 1 回まで");
    await expect(sec.getByTestId("agent-login-retry")).toBeVisible();
    // W70: the start's rate limit and the 50-agent limit come through the same path
    stack.setAgentLoginRefuse("ログインの開始が多すぎる。少し待ってからやり直す");
    await page.clock.fastForward(10_000);
    await sec.getByTestId("agent-login-retry").click();
    await expect(sec.getByTestId("agent-login-error")).toHaveText("ログインの開始が多すぎる。少し待ってからやり直す");
    await sec.getByTestId("agent-login-close").click();
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("wizard-name").fill("over-limit");
    await page.getByTestId("wizard-save").click();
    await expect(page.getByTestId("wizard-error")).toHaveText("名前つきの agent は 50 個までしか作れない。使わない agent を外してから作る");
  });

  test("agent login (e2): claude without a URL shows retry and still takes a code", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-url")).toHaveText(URL_);
    stack.patchAgentLogin({ loginUrl: null });
    await expect(panel.getByTestId("agent-login-state")).toHaveText("認証の URL を取れなかった。やり直すか、別の画面で開いた認証のコードを貼る");
    await expect(panel.getByTestId("agent-login-url")).toHaveCount(0);
    const retry = panel.getByTestId("agent-login-retry");
    await expect(retry).toBeVisible();
    // W73 L5: disabled for 10 s from the start, with 「あと n 秒」
    await expect(retry).toBeDisabled();
    await expect(panel.getByTestId("agent-login-retry-wait")).toHaveText(/^あと \d+ 秒$/);
    await page.clock.fastForward(10_000);
    await expect(retry).toBeEnabled();
    await expect(panel.getByTestId("agent-login-retry-wait")).toHaveCount(0);
    await panel.getByTestId("agent-login-code").fill("other-code");
    await panel.getByTestId("agent-login-submit").click();
    await expect(panel.getByTestId("agent-login-state")).toHaveText("確かめている…");
    expect(loginOps(stack).at(-1)!.variables.code).toBe("other-code");
  });

  test("agent login: the note on what is per agent and what is shared", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    await expect(sec.getByTestId("named-agents-note")).toHaveText("ログインはエージェントごと。skill・command・過去の会話は共通");
  });

  test("agent login (f): a center without the agent logins shows no login buttons, and the add ends at the save", async ({ page, stack }) => {
    const sec = await openSettings(page, stack, OLD, { v2: false, login: false });
    await rowOf(sec, "work").getByTestId("named-agent-row-menu").click();
    await expect(page.getByRole("menuitem", { name: "変更" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /ログイン/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("wizard-name").fill("w2");
    await page.getByTestId("wizard-save").click();
    await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
    await expect(rowOf(sec, "w2")).toBeVisible();
  });

  test("agent login (f2): a center before 0.1.111 has no paste to choose, and 「ログイン」 starts the browser login at once", async ({ page, stack }) => {
    const sec = await openSettings(page, stack, OLD.map((a) => ({ ...a, login: "NONE" })), { v2: false });
    await rowOf(sec, "work").getByTestId("named-agent-row-login-button").click();
    await expect(sec.getByTestId("agent-login-url")).toHaveText(URL_);
    await expect(sec.getByTestId("agent-login-methods")).toHaveCount(0);
  });
}

const leave = (page: Page) => page.getByTestId("center-tabs").getByRole("tab").first().click();

/** W72: the panel going away (M1), polls failing (M2), polling stops after close (M3). */
export function namedAgentsLoginCloseTests() {
  test("agent login (h): a tab switch does not cancel; back, the same attempt goes on. 「やめる」 and closing cancel claude's WAITING_CODE once; codex's WAITING_DEVICE is left", async ({ page, stack }) => {
    const cancels = () => loginOps(stack).filter((o) => o.name === "cancelAgentLogin").length;
    const sec = await openSettings(page, stack, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    const first = stack.agentLogin()!.attemptId;
    await leave(page);
    await page.waitForTimeout(500);
    expect(cancels()).toBe(0);
    await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
    await menu(page, sec, "work", "続きを開く");
    const back = sec.getByTestId("agent-login");
    await expect(back.getByTestId("agent-login-url")).toHaveText(URL_);
    expect(stack.agentLogin()!.attemptId).toBe(first);
    expect(stack.agentLogin()!.state).toBe("WAITING_CODE");
    // closing on purpose (on the card) cancels once
    await menu(page, sec, "work", "ログインを閉じる");
    await expect(sec.getByTestId("agent-login")).toHaveCount(0);
    await expect.poll(cancels).toBe(1);
    // 「やめる」 cancels once
    await page.clock.fastForward(11_000);
    const p3 = await openLogin(page, sec, "work");
    await expect(p3.getByTestId("agent-login-code")).toBeVisible();
    await p3.getByTestId("agent-login-cancel").click();
    await expect.poll(cancels).toBe(2);
    await p3.getByTestId("agent-login-close").click();
    // codex: closing WAITING_DEVICE does not cancel
    const p2 = await openLogin(page, sec, "cx");
    await expect(p2.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
    await rowOf(sec, "cx").getByTestId("named-agent-row-login-button").click(); // 「閉じる」
    await expect(sec.getByTestId("agent-login")).toHaveCount(0);
    await leave(page);
    await page.waitForTimeout(500);
    expect(cancels()).toBe(2);
  });

  test("agent login (i): 3 failed polls say the center is unreachable; a null attempt offers retry and stops polling", async ({ page, stack }) => {
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    stack.setAgentLoginPollFail(true);
    await expect(panel.getByTestId("agent-login-unreachable")).toHaveText("center に繋がらない（再試行している）", { timeout: 10_000 });
    stack.setAgentLoginPollFail(false);
    await expect(panel.getByTestId("agent-login-unreachable")).toHaveCount(0, { timeout: 5_000 });
    stack.patchAgentLogin({ attemptId: "gone" });
    await expect(panel.getByTestId("agent-login-lost")).toHaveText("ログインの状態が分からなくなった。やり直す", { timeout: 5_000 });
    await expect(panel.getByTestId("agent-login-retry")).toBeVisible();
    const n = stack.agentLoginPolls();
    await page.waitForTimeout(3_500);
    expect(stack.agentLoginPolls()).toBe(n);
  });

  test("agent login (j): after the panel is closed, no more agentLoginAttempt queries for 4 s", async ({ page, stack }) => {
    const sec = await openSettings(page, stack, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
    const panel = await openLogin(page, sec, "cx");
    await expect(panel.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
    await expect.poll(() => stack.agentLoginPolls(), { timeout: 5_000 }).toBeGreaterThan(0);
    await leave(page);
    await page.waitForTimeout(300);
    const n = stack.agentLoginPolls();
    await page.waitForTimeout(4_000);
    expect(stack.agentLoginPolls()).toBe(n);
  });

  test("agent login (k): closing the whole settings dialog (×) cancels claude's WAITING_CODE once", async ({ page, stack }) => {
    const cancels = () => loginOps(stack).filter((o) => o.name === "cancelAgentLogin").length;
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("center-tabs")).toHaveCount(0);
    await expect.poll(cancels).toBe(1);
  });

  test("agent login (m1-i): changing another named agent keeps the open login panel and does not cancel", async ({ page, stack }) => {
    const cancels = () => loginOps(stack).filter((o) => o.name === "cancelAgentLogin").length;
    const sec = await openSettings(page, stack, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    const first = stack.agentLogin()!.attemptId;
    await sec.getByTestId("named-agent-row-cx").getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await sec.getByTestId("named-agent-edit-name").fill("cx2");
    await sec.getByTestId("named-agent-edit-save").click();
    await expect(sec.getByTestId("named-agent-row-cx2")).toBeVisible();
    await expect(sec.getByTestId("named-agent-row-work").getByTestId("agent-login-code")).toBeVisible();
    await expect(sec.getByTestId("agent-login-url")).toHaveText(URL_);
    expect(stack.agentLogin()!.attemptId).toBe(first);
    await page.waitForTimeout(300);
    expect(cancels()).toBe(0);
  });

  test("agent login (m1-ii): 「続きを開く」 on an IN_PROGRESS card goes on with the same attempt", async ({ page, stack }) => {
    const cancels = () => loginOps(stack).filter((o) => o.name === "cancelAgentLogin").length;
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    const first = stack.agentLogin()!.attemptId;
    await leave(page);
    await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
    const resume = sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login-button");
    await expect(resume).toHaveText("続きを開く");
    await resume.click();
    await expect(sec.getByTestId("agent-login-url")).toHaveText(URL_);
    await expect(sec.getByTestId("agent-login-code")).toBeVisible();
    expect(stack.agentLogin()!.attemptId).toBe(first);
    expect(stack.agentLogin()!.state).toBe("WAITING_CODE");
    expect(cancels()).toBe(0);
  });

  test("agent login (l-a): W77 「続きを開く」 on an old IN_PROGRESS reads the list again and starts no new login", async ({ page, stack }) => {
    const starts = () => loginOps(stack).filter((o) => o.name === "startAgentLogin").length;
    const sec = await openSettings(page, stack, AGENTS.map((a) => (a.id === "a2" ? { ...a, loginStatus: "IN_PROGRESS" } : a)));
    const resume = sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login-button");
    await expect(resume).toHaveText("続きを開く");
    stack.setNamedAgents(AGENTS.map((a) => (a.id === "a2" ? { ...a, login: "OK" } : a)));
    await resume.click();
    await expect(sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login")).toContainText(/済/);
    await expect(sec.getByTestId("agent-login")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(starts()).toBe(0);
  });

  test("agent login (l-b): W77 a login left by a tab switch is cancelled once when the settings dialog is closed (×)", async ({ page, stack }) => {
    const cancels = () => loginOps(stack).filter((o) => o.name === "cancelAgentLogin").length;
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    await expect(panel.getByTestId("agent-login-code")).toBeVisible();
    const first = stack.agentLogin()!.attemptId;
    await leave(page);
    await page.waitForTimeout(300);
    expect(cancels()).toBe(0);
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("center-tabs")).toHaveCount(0);
    await expect.poll(cancels).toBe(1);
    expect(loginOps(stack).find((o) => o.name === "cancelAgentLogin")!.variables.attemptId).toBe(first);
  });
}

export function namedAgentsLoginPhoneTests() {
  test("agent login (g): at 390x844 no sideways scroll, the URL wraps, the send button sits beside or right under the input", async ({ page, stack }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const sec = await openSettings(page, stack);
    const panel = await openLogin(page, sec, "work");
    const url = panel.getByTestId("agent-login-url");
    await expect(url).toHaveText(URL_);
    const over = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(over[0]).toBeLessThanOrEqual(over[1]!);
    const ub = (await url.boundingBox())!;
    expect(ub.x + ub.width).toBeLessThanOrEqual(390);
    expect(ub.height).toBeGreaterThan(30); // more than one line: it wrapped
    const ib = (await panel.getByTestId("agent-login-code").boundingBox())!;
    const sb = (await panel.getByTestId("agent-login-submit").boundingBox())!;
    const beside = Math.abs(sb.y + sb.height / 2 - (ib.y + ib.height / 2)) < ib.height && sb.x >= ib.x + ib.width - 1;
    const under = sb.y >= ib.y + ib.height - 1 && sb.y - (ib.y + ib.height) < 40;
    expect(beside || under).toBe(true);
    expect(sb.x + sb.width).toBeLessThanOrEqual(390);
  });
}
