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
  agentsV2: boolean;
  centerAgentSet: (id: string, patch: Record<string, unknown>) => void;
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const read = <K extends keyof M>(page: Page, k: K) => page.evaluate((key) => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__[key], k) as Promise<M[K]>;

// 0.1.111: every agent is alike. claude and codex came from the terminal's login (TERMINAL), "work" has a login of its own.
const base = { path: null, version: null, versionReason: null, warning: null, login: "NONE", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "codex", name: "codex", kind: "codex", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", sessions: ["pm-a"], sessionCount: 1 },
];
test.use({ seed: boardSeed });

async function openSettings(page: Page, named: unknown = AGENTS, center: { v2?: boolean; login?: boolean } = {}) {
  await page.clock.install(); // W73 L5: 「やり直す」 waits 10 s from the start; the tests move the clock
  await page.goto("/");
  await mock(page, (m, a) => { m.center.enabled = true; m.agentsV2 = a.v2; m.agentLoginSupported = a.login; m.namedAgents = structuredClone(a.named) as Record<string, unknown>[]; }, { named, v2: center.v2 ?? true, login: center.login ?? true });
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

/** A center before the agent logins (no agentLogin API), with its two default agents. */
const OLD = AGENTS.map((a) => ({ ...a, isDefault: a.id !== "a2", login: "UNKNOWN" }));
const loginOps = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => /AgentLogin/.test(o.op) && o.op !== "AgentLoginAttempt");
/** Move the attempt on; `ok`: the center also lists the agent as logged in. */
const setState = (page: Page, s: Record<string, unknown>, ok = false) =>
  mock(page, (m, a) => {
    Object.assign(m.agentLogin!, a.s);
    if (a.ok) m.centerAgentSet(String(m.agentLogin!.agentId), { login: "OK", loginStatus: "SIGNED_IN", loginReason: null, loginHome: "OWN", loginMethod: "BROWSER" });
  }, { s, ok });
type Scope = ReturnType<Page["getByTestId"]>;
const rowOf = (sec: Scope, name: string) => sec.getByTestId(`named-agent-row-${name}`);
async function menu(page: Page, sec: Scope, row: string, item: string) {
  await rowOf(sec, row).getByTestId("named-agent-row-menu").click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
/** The card's menu 「ログイン」, then the browser login (nothing is started before it is chosen). */
async function openRowLogin(page: Page, sec: Scope, row: string, item = "ログイン") {
  await menu(page, sec, row, item);
  await rowOf(sec, row).getByTestId("agent-login-method-browser").click();
  return sec.getByTestId("agent-login");
}

test("(a) add: save → the browser login → URL and code → send → verifying → logged in → the list says so", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-add").click();
  const wiz = page.getByTestId("add-agent-wizard");
  await wiz.getByTestId("wizard-next").click();
  await wiz.getByTestId("wizard-name").fill("w2");
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "login");
  // nothing is started until the way is chosen
  await expect(wiz.getByTestId("agent-login")).toHaveCount(0);
  expect(await loginOps(page)).toEqual([]);
  await wiz.getByTestId("agent-login-method-browser").click();
  const panel = wiz.getByTestId("agent-login");
  await expect(panel.getByTestId("agent-login-url")).toHaveText("https://login.example.invalid/oauth?x=1");
  await expect(panel.getByTestId("agent-login-remaining")).toContainText(/残り (10:00|9:5\d)/);
  await panel.getByTestId("agent-login-code").fill("good-code");
  await panel.getByTestId("agent-login-submit").click();
  await expect(panel.getByTestId("agent-login-state")).toHaveText("確かめている…");
  await setState(page, { state: "SUCCEEDED" }, true);
  await expect(wiz.getByTestId("wizard-done")).toBeVisible();
  await wiz.getByTestId("wizard-close").click();
  await expect(wiz).toHaveCount(0);
  await expect(rowOf(sec, "w2").getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
  const ops = await loginOps(page);
  expect(ops.map((o) => o.op)).toEqual(["StartAgentLogin", "SubmitAgentLoginCode"]);
  expect(ops[0].vars).toEqual({ agentId: "a3" });
  expect(ops[1].vars.code).toBe("good-code");
});

test("(b) codex: URL and the device code, no input; SUCCEEDED by the poll", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
  const panel = await openRowLogin(page, sec, "cx");
  await expect(panel.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
  await expect(panel.getByTestId("agent-login-url")).toBeVisible();
  await expect(panel.getByTestId("agent-login-code")).toHaveCount(0);
  await setState(page, { state: "SUCCEEDED" }, true);
  await expect(panel.getByTestId("agent-login-state")).toHaveText("ログインできた");
  await expect(rowOf(sec, "cx").getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
});

test("(c) a wrong code, a timeout and cancel show the reason and retry", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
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

test("(d) the menu: log in / log in again / check, the same for every agent", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "ok", kind: "claude", login: "OK" }]);
  for (const name of ["claude", "codex", "ok"]) {
    await rowOf(sec, name).getByTestId("named-agent-row-menu").click();
    for (const item of ["ログインし直す", "確認し直す", "変更", "外す"]) await expect(page.getByRole("menuitem", { name: item, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
  await rowOf(sec, "work").getByTestId("named-agent-row-menu").click();
  await expect(page.getByRole("menuitem", { name: "ログイン", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await menu(page, sec, "ok", "確認し直す");
  await expect(rowOf(sec, "ok").getByTestId("named-agent-login-note")).toHaveText("確かめた。ログイン済み（操作は不要）");
  expect((await loginOps(page)).map((o) => [o.op, o.vars.agentId])).toEqual([["CheckAgentLogin", "a3"]]);
});

test("(e) the center's refusal (the 10 s interval) is shown", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m) => { m.agentLoginRefuse = "同じ agent の login は 10 秒に 1 回まで"; });
  await openRowLogin(page, sec, "work");
  await expect(sec.getByTestId("agent-login-error")).toHaveText("同じ agent の login は 10 秒に 1 回まで");
  await expect(sec.getByTestId("agent-login-retry")).toBeVisible();
});

test("(e1) W73: the start's rate limit is shown", async ({ page }) => {
  const sec = await openSettings(page);
  await mock(page, (m) => { m.agentLoginRefuse = "ログインの開始が多すぎる。少し待ってからやり直す"; });
  await openRowLogin(page, sec, "work");
  await expect(sec.getByTestId("agent-login-error")).toHaveText("ログインの開始が多すぎる。少し待ってからやり直す");
  await expect(sec.getByTestId("agent-login-retry")).toBeVisible();
});

test("(e2) W73: the 50-agent limit is shown on the add", async ({ page }) => {
  const sec = await openSettings(page);
  await sec.getByTestId("named-agent-add").click();
  await page.getByTestId("wizard-next").click();
  await page.getByTestId("wizard-name").fill("over-limit");
  await page.getByTestId("wizard-save").click();
  await expect(page.getByTestId("wizard-error")).toHaveText("名前つきの agent は 50 個までしか作れない。使わない agent を外してから作る");
});

test("(e3) W73: claude without a URL shows retry (disabled for 10 s from the start, 「あと n 秒」) and still takes a code", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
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

test("(f) a center without the agent logins: no login buttons, and the add ends at the save", async ({ page }) => {
  const sec = await openSettings(page, OLD, { v2: false, login: false });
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
  expect(await loginOps(page)).toEqual([]);
});

test("(f2) a center before 0.1.111: no paste to choose, 「ログイン」 starts the browser login at once; an agent it cannot log in says why", async ({ page }) => {
  const sec = await openSettings(page, OLD.map((a) => ({ ...a, login: a.id === "a2" ? "NONE" : "UNKNOWN" })), { v2: false });
  await expect(rowOf(sec, "work").getByTestId("named-agent-row-login")).toHaveText("ログインが必要: ログインしていない");
  await rowOf(sec, "work").getByTestId("named-agent-row-login-button").click();
  await expect(sec.getByTestId("agent-login-url")).toBeVisible();
  await expect(sec.getByTestId("agent-login-methods")).toHaveCount(0);
  await rowOf(sec, "claude").getByTestId("named-agent-row-login-button").click();
  await expect(sec.getByTestId("agent-login-error")).toHaveText("既定の agent は login できない");
});

const polls = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => o.op === "AgentLoginAttempt").length;
const leave = (page: Page) => page.getByTestId("center-tabs").getByRole("tab").first().click();

const cancelCount = async (page: Page) => (await loginOps(page)).filter((o) => o.op === "CancelAgentLogin").length;
const attempt = (page: Page) => read(page, "agentLogin") as Promise<Record<string, unknown>>;
test("(g) W75: a tab switch does not cancel; back, the same attempt goes on. Closing it on the card and 「やめる」 cancel claude's WAITING_CODE once each; codex's WAITING_DEVICE is left", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  const first = (await attempt(page)).attemptId;
  const url = await panel.getByTestId("agent-login-url").textContent();
  await leave(page);
  await page.waitForTimeout(500);
  expect(await cancelCount(page)).toBe(0);
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  await menu(page, sec, "work", "続きを開く");
  const back = sec.getByTestId("agent-login");
  await expect(back.getByTestId("agent-login-url")).toHaveText(url!);
  expect((await attempt(page)).attemptId).toBe(first);
  expect((await attempt(page)).state).toBe("WAITING_CODE");
  await menu(page, sec, "work", "ログインを閉じる");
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
  await rowOf(sec, "cx").getByTestId("named-agent-row-login-button").click(); // 「閉じる」
  await expect(sec.getByTestId("agent-login")).toHaveCount(0);
  await leave(page);
  await page.waitForTimeout(500);
  expect(await cancelCount(page)).toBe(2);
});

test("(g2) W75: closing the whole settings dialog (×) cancels claude's WAITING_CODE once", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("center-tabs")).toHaveCount(0);
  await expect.poll(() => cancelCount(page)).toBe(1);
});

test("(h) W72 M2: 3 failed polls say the center is unreachable, a success clears it; a null attempt offers retry and stops polling", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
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
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
  await openRowLogin(page, sec, "cx");
  await expect(sec.getByTestId("agent-login-device-code")).toHaveText("ABCD-1234");
  await expect.poll(() => polls(page), { timeout: 5_000 }).toBeGreaterThan(0);
  await leave(page);
  await page.waitForTimeout(300);
  const n = await polls(page);
  await page.waitForTimeout(4_000);
  expect(await polls(page)).toBe(n);
});

test("(j) every agent has its login button on the card in every state; only 「ログインが必要」 has the prominent one", async ({ page }) => {
  const st = (id: string, loginStatus: string, loginReason: string | null = null, more = {}) => ({ ...base, id, name: id, kind: "claude", loginStatus, loginReason, ...more });
  const sec = await openSettings(page, [
    ...AGENTS,
    st("in", "SIGNED_IN", null, { loginExpiresAt: new Date(2027, 0, 15, 12).getTime() }),
    st("need", "NEEDS_LOGIN", "期限が切れた（12月1日）"),
    st("checking", "CHECKING"),
    st("unknown", "UNAVAILABLE", "実行 file が見つからない"),
    st("progress", "IN_PROGRESS"),
  ]);
  const want: [string, string, string][] = [
    ["claude", "ログイン済み（操作は不要）", "ログインし直す"],
    ["in", "ログイン済み（操作は不要） · 1月15日まで", "ログインし直す"],
    ["need", "ログインが必要: 期限が切れた（12月1日）", "ログイン"],
    ["checking", "確認中", "ログインし直す"],
    ["unknown", "確認できない: 実行 file が見つからない", "ログインし直す"],
    ["progress", "ログイン中", "続きを開く"],
  ];
  for (const [name, text, button] of want) {
    await expect(rowOf(sec, name).getByTestId("named-agent-row-login")).toHaveText(text);
    const b = rowOf(sec, name).getByTestId("named-agent-row-login-button");
    await expect(b).toHaveText(button);
    await expect(b).toBeEnabled();
  }
  await expect(sec).not.toContainText("未確認");
  // pressed on one that is logged in: the ways are offered, nothing is started
  await rowOf(sec, "in").getByTestId("named-agent-row-login-button").click();
  await expect(rowOf(sec, "in").getByTestId("agent-login-methods")).toBeVisible();
  await expect(rowOf(sec, "in").getByTestId("named-agent-row-login-button")).toHaveText("閉じる");
  expect(await loginOps(page)).toEqual([]);
});

test("(k) W72 L4: a center without the agent logins has no login button on the card", async ({ page }) => {
  const sec = await openSettings(page, OLD, { v2: false, login: false });
  await expect(sec.getByTestId("named-agent-row-work")).toBeVisible();
  await expect(sec.getByTestId("named-agent-row-login-button")).toHaveCount(0);
});

test("(m1-i) W76: changing another named agent keeps the open login panel and does not cancel", async ({ page }) => {
  const sec = await openSettings(page, [...AGENTS, { ...base, id: "a3", name: "cx", kind: "codex" }]);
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

test("(m1-ii) W76: 「続きを開く」 on an IN_PROGRESS card goes on with the same attempt", async ({ page }) => {
  const sec = await openSettings(page);
  const panel = await openRowLogin(page, sec, "work");
  await expect(panel.getByTestId("agent-login-code")).toBeVisible();
  const first = (await attempt(page)).attemptId;
  const url = await panel.getByTestId("agent-login-url").textContent();
  await leave(page);
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const resume = sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-login-button");
  await expect(resume).toHaveText("続きを開く");
  await resume.click();
  await expect(sec.getByTestId("agent-login-url")).toHaveText(url!);
  await expect(sec.getByTestId("agent-login-code")).toBeVisible();
  expect((await attempt(page)).attemptId).toBe(first);
  expect((await attempt(page)).state).toBe("WAITING_CODE");
  expect(await cancelCount(page)).toBe(0);
});
