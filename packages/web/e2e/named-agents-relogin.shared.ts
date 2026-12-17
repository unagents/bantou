import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions } from "./fixtures";
import type { Stack } from "./stack";

// W68: a named agent's session that asks for a login opens the agent's login (AgentReloginDialog); after it, its sessions
// are restarted (the same checks as the desktop's e2e/named-agents-relogin.spec.ts), at PC and phone width.
const base = { path: null, version: null, versionReason: null, warning: null, login: "NONE", sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", isDefault: false, loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude", isDefault: false },
];

function seed(stack: Stack, refusal: Record<string, string> = {}) {
  stack.setNamedAgents(AGENTS);
  stack.setAgentsV2(true);
  stack.setAgentLoginSupported(true);
  stack.setAgentLoginRefuse(null);
  stack.center.tools.set("restart_refusal", refusal as never);
  stack.center.tools.set("session_list", [
    { name: "alpha", state: "connected", agentId: "a2", agentName: "work", auth: "login_required" },
    { name: "beta", state: "connected", agentId: "a2", agentName: "work", auth: "login_required" },
    { name: "gamma", state: "connected", agentId: "a2", agentName: "work", auth: "ok" },
    { name: "delta", state: "connected", auth: "login_required" },
  ] as never);
}

const restarts = (stack: Stack) => stack.mutations.filter((m) => m.name === "restartSession").map((m) => String(m.variables.name)).sort();

async function openRelogin(page: Page, name: string, phone: boolean) {
  await page.goto(`/s/${name}`);
  if (phone) {
    await openPhoneActions(page);
    await page.getByTestId("phone-relogin-open").click();
  }
  else await page.getByTestId("conversation-auth").first().click();
}

export function namedAgentsReloginTests(phone: boolean) {
  test.beforeEach(async ({ page }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
  });

  test.afterEach(({ stack }) => {
    stack.center.tools.delete("restart_refusal");
  });

  test("relogin (a): a named agent's session opens the agent's login, not LoginDialog; it fits the width", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await expect(dlg).toBeVisible();
    await expect(page.getByText("agent『work』のログイン")).toBeVisible();
    await expect(dlg.getByTestId("agent-relogin-note")).toHaveText("この agent を使う session は、ログインの後に起こし直される");
    await expect(page.getByTestId("login-dialog")).toHaveCount(0);
    const code = dlg.getByTestId("agent-login-code");
    const send = dlg.getByTestId("agent-login-submit");
    await expect(code).toBeVisible();
    await expect(send).toBeVisible();
    const vw = page.viewportSize()!.width;
    for (const el of [code, send]) {
      const b = (await el.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(vw);
    }
    const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(sw).toBeLessThanOrEqual(cw!);
  });

  test("relogin (b): after the login, restartSession goes to the session and the same agent's other LOGIN_REQUIRED sessions", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await dlg.getByTestId("agent-login-code").fill("good-code");
    await dlg.getByTestId("agent-login-submit").click();
    await expect.poll(() => stack.mutations.some((m) => m.name === "submitAgentLoginCode")).toBe(true);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect.poll(() => restarts(stack)).toEqual(["alpha", "beta"]);
    await expect(dlg).toHaveCount(0);
  });

  test("relogin (c): a default agent's session keeps LoginDialog", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "delta", phone);
    await expect(page.getByTestId("login-dialog")).toBeVisible();
    await expect(page.getByTestId("agent-relogin-dialog")).toHaveCount(0);
  });

  test("relogin (d): a restart the center refuses is listed and the dialog stays open", async ({ page, stack }) => {
    seed(stack, { beta: "session が見つからない" });
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await dlg.getByTestId("agent-login-code").fill("good-code");
    await dlg.getByTestId("agent-login-submit").click();
    await expect.poll(() => stack.mutations.some((m) => m.name === "submitAgentLoginCode")).toBe(true);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect(dlg.getByTestId("agent-relogin-restart-errors")).toContainText("beta を起こし直せなかった: session が見つからない");
    expect(restarts(stack)).toEqual(["alpha", "beta"]);
    await expect(dlg).toBeVisible();
  });

  test("relogin (e): W73 the opened session no longer LOGIN_REQUIRED at the success (another screen restarted it) gets no restartSession", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await dlg.getByTestId("agent-login-code").fill("good-code");
    await dlg.getByTestId("agent-login-submit").click();
    await expect.poll(() => stack.mutations.some((m) => m.name === "submitAgentLoginCode")).toBe(true);
    const list = stack.center.tools.get("session_list") as unknown as Record<string, unknown>[];
    stack.center.tools.set("session_list", list.map((r) => (r.name === "alpha" ? { ...r, auth: "ok" } : r)) as never);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect.poll(() => restarts(stack)).toEqual(["beta"]);
    await expect(dlg).toHaveCount(0);
  });

  test("relogin (f): W73 「やり直す」 after a refused restart goes again only to the failed session", async ({ page, stack }) => {
    seed(stack, { beta: "session が見つからない" });
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await dlg.getByTestId("agent-login-code").fill("good-code");
    await dlg.getByTestId("agent-login-submit").click();
    await expect.poll(() => stack.mutations.some((m) => m.name === "submitAgentLoginCode")).toBe(true);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect(dlg.getByTestId("agent-relogin-restart-errors")).toContainText("beta を起こし直せなかった");
    expect(restarts(stack)).toEqual(["alpha", "beta"]);
    stack.center.tools.set("restart_refusal", {} as never);
    await dlg.getByTestId("agent-relogin-restart-retry").click();
    await expect.poll(() => restarts(stack)).toEqual(["alpha", "beta", "beta"]);
    await expect(dlg).toHaveCount(0);
  });

  test("relogin (g): W75 M2 a failed read of the list after SUCCEEDED restarts nothing; 「やり直す」 reads again and goes only to the sessions still LOGIN_REQUIRED", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await dlg.getByTestId("agent-login-code").fill("good-code");
    await dlg.getByTestId("agent-login-submit").click();
    await expect.poll(() => stack.mutations.some((m) => m.name === "submitAgentLoginCode")).toBe(true);
    stack.center.tools.set("sessions_unreachable", "center に繋がらない" as never);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect(dlg.getByTestId("agent-relogin-list-unreachable")).toHaveText("session の一覧を読めなかった。ログインは済んでいる。「やり直す」で起こし直す");
    await expect(dlg.getByTestId("agent-relogin-restart-retry")).toBeVisible();
    await page.waitForTimeout(500);
    expect(restarts(stack)).toEqual([]);
    stack.center.tools.delete("sessions_unreachable");
    // meanwhile alpha was restarted elsewhere: only beta is still LOGIN_REQUIRED
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "connected", agentId: "a2", agentName: "work", auth: "ok" },
      { name: "beta", state: "connected", agentId: "a2", agentName: "work", auth: "login_required" },
      { name: "gamma", state: "connected", agentId: "a2", agentName: "work", auth: "ok" },
      { name: "delta", state: "connected", auth: "login_required" },
    ] as never);
    await dlg.getByTestId("agent-relogin-restart-retry").click();
    await expect.poll(() => restarts(stack)).toEqual(["beta"]);
    await expect(dlg).toHaveCount(0);
  });

  for (const how of ["×", "Esc"] as const) {
    test(`relogin (h): W75 M1 closing the dialog by ${how} cancels the WAITING_CODE login once`, async ({ page, stack }) => {
      seed(stack);
      await openRelogin(page, "alpha", phone);
      const dlg = page.getByTestId("agent-relogin-dialog");
      await expect(dlg.getByTestId("agent-login-code")).toBeVisible();
      if (how === "Esc") await page.keyboard.press("Escape");
      else await page.getByRole("dialog").getByRole("button", { name: /^(Close|閉じる)$/ }).click();
      await expect(dlg).toHaveCount(0);
      await expect.poll(() => stack.mutations.filter((m) => m.name === "cancelAgentLogin").length).toBe(1);
      await page.waitForTimeout(300);
      expect(stack.mutations.filter((m) => m.name === "cancelAgentLogin").length).toBe(1);
    });
  }

  // W77 (M-A): the opened session leaving the list for a moment does not make the dialog again (no new start, no cancel)
  async function blink(page: Page, stack: Stack, name: string) {
    const list = stack.center.tools.get("session_list") as unknown as Record<string, unknown>[];
    stack.center.tools.set("session_list", list.filter((r) => r.name !== name) as never);
    await stack.pushSessionsEvent("removed", name);
    await page.waitForTimeout(800);
    stack.center.tools.set("session_list", list as never);
    await stack.pushSessionsEvent("created", name);
    await page.waitForTimeout(800);
  }
  const count = (stack: Stack, name: string) => stack.mutations.filter((m) => m.name === name).length;

  test("relogin (i): W77 M-A after SUCCEEDED with a refused restart, the session leaving and coming back starts no new login", async ({ page, stack }) => {
    seed(stack, { beta: "session が見つからない" });
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await dlg.getByTestId("agent-login-code").fill("good-code");
    await dlg.getByTestId("agent-login-submit").click();
    await expect.poll(() => count(stack, "submitAgentLoginCode")).toBe(1);
    stack.patchAgentLogin({ state: "SUCCEEDED" }, "OK");
    await expect(dlg.getByTestId("agent-relogin-restart-errors")).toBeVisible();
    const starts = count(stack, "startAgentLogin");
    await blink(page, stack, "alpha");
    await expect(page.getByTestId("agent-relogin-dialog")).toBeVisible();
    expect(count(stack, "startAgentLogin")).toBe(starts);
  });

  test("relogin (ii): W77 M-A a FAILED login, the session leaving and coming back starts no new login", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    await expect(dlg.getByTestId("agent-login-code")).toBeVisible();
    stack.patchAgentLogin({ state: "FAILED", reason: "だめだった" });
    await expect(dlg.getByTestId("agent-login-retry")).toBeVisible();
    const starts = count(stack, "startAgentLogin");
    await blink(page, stack, "alpha");
    await expect(page.getByTestId("agent-relogin-dialog").getByTestId("agent-login")).toHaveAttribute("data-state", "FAILED");
    expect(count(stack, "startAgentLogin")).toBe(starts);
  });

  test("relogin (iii): W77 M-A waiting for a code, the session leaving and coming back keeps the same attempt and URL", async ({ page, stack }) => {
    seed(stack);
    await openRelogin(page, "alpha", phone);
    const dlg = page.getByTestId("agent-relogin-dialog");
    const url = await dlg.getByTestId("agent-login-url").getAttribute("href");
    const id = String(stack.agentLogin()?.attemptId);
    const starts = count(stack, "startAgentLogin");
    await blink(page, stack, "alpha");
    await expect(page.getByTestId("agent-relogin-dialog").getByTestId("agent-login-url")).toHaveAttribute("href", url!);
    expect(String(stack.agentLogin()?.attemptId)).toBe(id);
    expect(count(stack, "startAgentLogin")).toBe(starts);
    expect(count(stack, "cancelAgentLogin")).toBe(0);
  });
}
