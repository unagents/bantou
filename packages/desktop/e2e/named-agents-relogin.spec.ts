import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

// W67 (L6): a named agent's session that asks for a login opens the agent's login; after it, its sessions are restarted.
test.use({ seed: boardSeed });

type M = {
  center: { enabled: boolean };
  centerSessions: Record<string, unknown>[];
  namedAgents: Record<string, unknown>[] | null;
  agentLoginSupported: boolean;
  agentsV2: boolean;
  agentLogin: Record<string, unknown> | null;
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  restartFail: string[];
  loginCalls: { tool: string; name: string; resume?: boolean }[];
  centerAuth: (name: string, auth: string, loginError?: string | null) => void;
};
const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);
const read = <K extends keyof M>(page: Page, k: K) => page.evaluate((key) => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__[key], k) as Promise<M[K]>;


async function setup(page: Page, supported = true) {
  await page.goto("/");
  await mock(page, (m, a) => {
    m.center.enabled = true;
    m.agentLoginSupported = a;
    m.agentsV2 = a;
    m.namedAgents = [
      { path: null, version: null, versionReason: null, warning: null, login: "NONE", sessions: [], sessionCount: 0, id: "claude", name: "claude", kind: "claude", isDefault: false, loginHome: "TERMINAL" },
      { path: null, version: null, versionReason: null, warning: null, login: "NONE", sessions: [], sessionCount: 0, id: "a2", name: "work", kind: "claude", isDefault: false },
    ];
    for (const e of m.centerSessions) if (e.name === "careery" || e.name === "stroke-board") Object.assign(e, { agentId: "a2", agentName: "work" });
    m.centerAuth("careery", "login_required");
    m.centerAuth("stroke-board", "login_required");
    m.centerAuth("agent-messenger", "login_required");
  }, supported);
}

const cancelOps = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => o.op === "CancelAgentLogin").length;
const restarts = async (page: Page) => (await read(page, "loginCalls")).filter((c) => c.tool === "rc_start").map((c) => c.name).sort();

test("a named agent's session: the agent's login, then its LOGIN_REQUIRED sessions are restarted", async ({ page }) => {
  await setup(page);
  await pickSession(page, "careery");
  await page.getByTestId("conversation-auth").click();
  const dlg = page.getByTestId("agent-relogin-dialog");
  await expect(dlg).toBeVisible();
  await expect(page.getByText("agent『work』のログイン")).toBeVisible();
  await expect(dlg.getByTestId("agent-relogin-note")).toHaveText("この agent を使う session は、ログインの後に起こし直される");
  await expect(page.getByTestId("login-dialog")).toHaveCount(0);
  await dlg.getByTestId("agent-login-code").fill("good-code");
  await dlg.getByTestId("agent-login-submit").click();
  await mock(page, (m) => { m.agentLogin!.state = "SUCCEEDED"; });
  await expect.poll(() => restarts(page)).toEqual(["careery", "stroke-board"]);
  await expect(dlg).toHaveCount(0);
});

test("W73: the opened session no longer waiting for a login (another screen restarted it) is not restarted again", async ({ page }) => {
  await setup(page);
  await pickSession(page, "careery");
  await page.getByTestId("conversation-auth").click();
  const dlg = page.getByTestId("agent-relogin-dialog");
  await dlg.getByTestId("agent-login-code").fill("good-code");
  await dlg.getByTestId("agent-login-submit").click();
  await mock(page, (m) => {
    m.centerAuth("careery", "ok");
    m.agentLogin!.state = "SUCCEEDED";
  });
  await expect.poll(() => restarts(page)).toEqual(["stroke-board"]);
  await expect(dlg).toHaveCount(0);
});

test("W73: a failed restart shows 「やり直す」, which restarts only the failed one again", async ({ page }) => {
  await setup(page);
  await mock(page, (m) => { m.restartFail = ["stroke-board"]; });
  await pickSession(page, "careery");
  await page.getByTestId("conversation-auth").click();
  const dlg = page.getByTestId("agent-relogin-dialog");
  await dlg.getByTestId("agent-login-code").fill("good-code");
  await dlg.getByTestId("agent-login-submit").click();
  await mock(page, (m) => { m.agentLogin!.state = "SUCCEEDED"; });
  await expect(dlg.getByTestId("agent-relogin-restart-errors")).toContainText("stroke-board を起こし直せなかった");
  expect(await restarts(page)).toEqual(["careery"]);
  await mock(page, (m) => { m.restartFail = []; });
  await dlg.getByTestId("agent-relogin-restart-retry").click();
  await expect.poll(() => restarts(page)).toEqual(["careery", "stroke-board"]);
  await expect(dlg).toHaveCount(0);
});

test("an agent on the terminal's login: its session keeps the session's re-login (LoginDialog), also with 2 agents", async ({ page }) => {
  await setup(page);
  await pickSession(page, "agent-messenger");
  await page.getByTestId("conversation-auth").click();
  await expect(page.getByTestId("login-dialog")).toBeVisible();
  await expect(page.getByTestId("agent-relogin-dialog")).toHaveCount(0);
});

test("0.1.111: once claude has a login of its own, its session's re-login is the agent's", async ({ page }) => {
  await setup(page);
  await mock(page, (m) => {
    m.namedAgents!.find((a) => a.id === "claude")!.loginHome = "OWN";
    Object.assign(m.centerSessions.find((e) => e.name === "agent-messenger")!, { agent: "claude", agentId: "claude", agentName: "claude" });
    m.centerAuth("agent-messenger", "login_required");
  });
  await pickSession(page, "agent-messenger");
  await page.getByTestId("conversation-auth").click();
  await expect(page.getByTestId("agent-relogin-dialog")).toBeVisible();
  await expect(page.getByText("agent『claude』のログイン")).toBeVisible();
  await expect(page.getByTestId("login-dialog")).toHaveCount(0);
});

test("an older center: a named agent's session keeps LoginDialog", async ({ page }) => {
  await setup(page, false);
  await pickSession(page, "careery");
  await page.getByTestId("conversation-auth").click();
  await expect(page.getByTestId("login-dialog")).toBeVisible();
  await expect(page.getByTestId("agent-relogin-dialog")).toHaveCount(0);
});

test("the side row's key mark shows for a named agent's session as for the default agent's", async ({ page }) => {
  await setup(page);
  for (const name of ["careery", "stroke-board", "agent-messenger"]) {
    const row = page.locator(`[data-testid="side-row"][data-name="${name}"]`);
    await expect(row.getByTestId("side-auth"), name).toHaveAttribute("data-auth", "login_required");
  }
});

test("W76 (W75 M2): a failed read of the list after SUCCEEDED restarts nothing; 「やり直す」 reads again and goes only to the sessions still LOGIN_REQUIRED", async ({ page }) => {
  await setup(page);
  await pickSession(page, "careery");
  await page.getByTestId("conversation-auth").click();
  const dlg = page.getByTestId("agent-relogin-dialog");
  await dlg.getByTestId("agent-login-code").fill("good-code");
  await dlg.getByTestId("agent-login-submit").click();
  await expect.poll(async () => (await read(page, "agentLogin"))?.state).toBe("VERIFYING");
  await mock(page, (m) => {
    (m as unknown as { centerUnreachableError: string | null }).centerUnreachableError = "center に繋がらない";
    m.agentLogin!.state = "SUCCEEDED";
  });
  await expect(dlg.getByTestId("agent-relogin-list-unreachable")).toHaveText("session の一覧を読めなかった。ログインは済んでいる。「やり直す」で起こし直す");
  await expect(dlg.getByTestId("agent-relogin-restart-retry")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await restarts(page)).toEqual([]);
  // meanwhile careery was restarted elsewhere: only stroke-board is still LOGIN_REQUIRED
  await mock(page, (m) => {
    (m as unknown as { centerUnreachableError: string | null }).centerUnreachableError = null;
    m.centerAuth("careery", "ok");
  });
  await dlg.getByTestId("agent-relogin-restart-retry").click();
  await expect.poll(() => restarts(page)).toEqual(["stroke-board"]);
  await expect(dlg).toHaveCount(0);
});

for (const how of ["×", "Esc"] as const) {
  test(`W76 (W75 M1): closing the dialog by ${how} cancels the WAITING_CODE login once`, async ({ page }) => {
    await setup(page);
    await pickSession(page, "careery");
    await page.getByTestId("conversation-auth").click();
    const dlg = page.getByTestId("agent-relogin-dialog");
    await expect(dlg.getByTestId("agent-login-code")).toBeVisible();
    const cancels = async () => (await read(page, "agentLogin"))?.state === "CANCELLED";
    if (how === "Esc") await page.keyboard.press("Escape");
    else await page.getByRole("dialog").getByRole("button", { name: /^(Close|閉じる)$/ }).click();
    await expect(dlg).toHaveCount(0);
    await expect.poll(cancels).toBe(true);
    await page.waitForTimeout(300);
    expect(await cancelOps(page)).toBe(1);
  });
}

// W77 (M-A): the opened session leaving the list for a moment does not make the dialog again (no new start, no cancel)
const startOps = async (page: Page) => (await read(page, "namedAgentOps")).filter((o) => o.op === "StartAgentLogin").length;
async function blink(page: Page, name: string) {
  await mock(page, (m, n) => {
    const i = m.centerSessions.findIndex((s) => s.name === n);
    (m as unknown as { __kept: unknown }).__kept = m.centerSessions.splice(i, 1)[0];
    (m as unknown as { __at: number }).__at = i;
  }, name);
  await page.waitForTimeout(3000);
  await mock(page, (m) => {
    const x = m as unknown as { __kept: Record<string, unknown>; __at: number };
    m.centerSessions.splice(x.__at, 0, x.__kept);
  });
  await page.waitForTimeout(3000);
}
for (const end of ["SUCCEEDED", "FAILED", "WAITING_CODE"] as const) {
  test(`W77 (M-A): ${end}, the session leaving the list and coming back starts no new login`, async ({ page }) => {
    await setup(page);
    if (end === "SUCCEEDED") await mock(page, (m) => void (m.restartFail = ["stroke-board"]));
    await pickSession(page, "careery");
    await page.getByTestId("conversation-auth").click();
    const dlg = page.getByTestId("agent-relogin-dialog");
    await expect(dlg.getByTestId("agent-login-code")).toBeVisible();
    const url = await dlg.getByTestId("agent-login-url").getAttribute("href");
    const id = (await read(page, "agentLogin"))?.attemptId;
    if (end !== "WAITING_CODE") await mock(page, (m, s) => void Object.assign(m.agentLogin ?? {}, { state: s, reason: s === "FAILED" ? "だめ" : null }), end);
    if (end === "SUCCEEDED") await expect(dlg.getByTestId("agent-relogin-restart-errors")).toBeVisible();
    else if (end === "FAILED") await expect(dlg.getByTestId("agent-login-retry")).toBeVisible();
    const starts = await startOps(page);
    await blink(page, "careery");
    const again = page.getByTestId("agent-relogin-dialog");
    await expect(again).toBeVisible();
    if (end === "FAILED") await expect(again.getByTestId("agent-login")).toHaveAttribute("data-state", "FAILED");
    if (end === "WAITING_CODE") {
      await expect(again.getByTestId("agent-login-url")).toHaveAttribute("href", url!);
      expect((await read(page, "agentLogin"))?.attemptId).toBe(id);
      expect(await cancelOps(page)).toBe(0);
    }
    expect(await startOps(page)).toBe(starts);
  });
}
