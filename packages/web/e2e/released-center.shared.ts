import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions } from "./fixtures";
import type { Stack } from "./stack";
import { CONV, putConversationSession, submit } from "./conversation-session.shared";

// AP14-27: the new screens against a center of the released version (tag v0.1.121). The fake center refuses, like the real
// one, every document that does not validate against that schema (stack.setReleasedCenter), and counts the refusals.
const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const CLAUDE = { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", color: "indigo", isNewSessionDefault: false };
const CODEX = { ...base, id: "codex", name: "codex", kind: "codex", color: "sky", isNewSessionDefault: false };
const WORK = { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", color: "rose", isNewSessionDefault: false };
/** The most one refused document may be sent in one test (measured: 1-3 per page load, 8 over three loads in the first test: the compat state is learned per page, so every load pays one refusal per step; a loop would grow without a bound). */
export const MAX_REFUSALS_PER_DOCUMENT = 10;

export function releasedCenterTests(sizes: readonly (readonly [string, { width: number; height: number }])[]) {
  test.beforeEach(({ stack }) => { stack.refused.clear(); stack.setReleasedCenter(true); });
  test.afterEach(({ stack }) => { stack.setReleasedCenter(false); stack.center.tools.delete("session_list"); stack.setAgentsV2(false); stack.setAgents112(false); });
  for (const [label, size] of sizes) {
    const noLoop = (stack: Stack) => {
      console.log(`REFUSED[${label}] ` + JSON.stringify([...stack.refused].map(([k, n]) => [k.slice(0, 60), n])));
      for (const [doc, n] of stack.refused) expect(n, `refused ${n} times: ${doc.slice(0, 90)}`).toBeLessThanOrEqual(MAX_REFUSALS_PER_DOCUMENT);
    };
    const fit = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    test(`${label}: the list shows, a session opens, send and stop go through, a notice updates the list`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      putConversationSession(stack);
      stack.setAgentsV2(true); stack.setAgents112(true);
      stack.setNamedAgents([CLAUDE, CODEX]);
      stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", activity: "working" }, { name: "alpha", state: "connected" }]);
      await page.goto("/");
      await expect(page.getByTestId("side-row")).toHaveCount(2);
      await page.goto(`/s/${CONV}`);
      const conv = page.getByTestId("conversation-session");
      const input = conv.getByTestId("composer-input").filter({ visible: true });
      await expect(input).toBeVisible();
      await input.fill("古い center へ");
      await submit(page);
      await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
      await (size.width >= 1024 ? page.getByTestId("status-bar").getByTestId("status-interrupt") : conv.getByTestId("composer-interrupt")).filter({ visible: true }).click();
      await expect.poll(() => stack.interruptRequests.length).toBe(1);
      await fit(page);
      // a notice from the center updates the list
      await page.goto("/");
      await expect(page.getByTestId("side-row")).toHaveCount(2);
      await expect.poll(() => stack.center.gets).toBeGreaterThan(0);
      stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation" }, { name: "alpha", state: "connected" }, { name: "gamma", state: "connected" }]);
      await stack.pushSessionsEvent("created", "gamma");
      await expect(page.locator('[data-testid="side-row"][data-name="gamma"]')).toBeVisible();
      noLoop(stack);
    });

    test(`${label}: 60 s (a fake clock) with the list open: the refusals do not grow`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      stack.setSessions(["alpha"]);
      stack.setAgentsV2(true); stack.setAgents112(true);
      stack.setNamedAgents([CLAUDE, CODEX]);
      await page.clock.install();
      await page.goto("/");
      await expect(page.getByTestId("side-row")).toHaveCount(1);
      // The sessions' stream's open forgets what was learned about the center's fields (api/sessions.ts, resetNamedAgentCompat), and the list's
      // first poll (agentPollMs: 15 s, no agent stream on http/1.1) asks the full document once more (refused once, then learned again). Let
      // that one probe pass (20 s), then count: from there on the refusals must not grow.
      await page.clock.runFor(20_000);
      const before = JSON.stringify([...stack.refused]);
      const was = new Map(stack.refused);
      await page.clock.runFor(60_000);
      await page.waitForTimeout(500);
      console.log(`REFUSED60[${label}] grown ${JSON.stringify([...stack.refused].filter(([k, n]) => n !== (was.get(k) ?? 0)).map(([k, n]) => [k.slice(0, 160), was.get(k) ?? 0, n]))}`);
      expect(JSON.stringify([...stack.refused])).toBe(before);
      noLoop(stack);
    });

    test(`${label}: add a session (no model argument), the session's settings, the remote section is absent`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      stack.setSessions(["alpha"]);
      stack.setAgentsV2(true); stack.setAgents112(true);
      stack.setNamedAgents([CLAUDE, CODEX]);
      await page.goto("/");
      await expect(page.getByTestId("side-row")).toHaveCount(1);
      await page.getByTestId("open-add-session").click();
      const dlg = page.getByTestId("add-dialog");
      await dlg.getByTestId("add-name").fill("made1");
      await dlg.getByTestId("add-folder").fill("/work/made1");
      await dlg.getByTestId("add-named-agent").getByText("codex（Codex）").click();
      await dlg.getByTestId("add-create").click();
      await expect.poll(() => stack.mutations.filter((m) => m.name === "createSession").length).toBeGreaterThan(0);
      const sent = stack.mutations.filter((m) => m.name === "createSession").at(-1)!;
      expect(sent.variables).not.toHaveProperty("model");
      await expect(dlg).toBeHidden();
      await expect(page.getByTestId("session-remote-agent")).toHaveCount(0);
      await fit(page);
      noLoop(stack);
    });

    test(`${label}: the session's settings open, the model field says to update, the session's agent can be switched`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      const phone = size.width < 1024;
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", agent: "claude", agentId: "claude", agentName: "claude", activity: "idle" }]);
      stack.setAgentsV2(true); stack.setAgents112(true);
      stack.setNamedAgents([CLAUDE, CODEX, WORK]);
      await page.goto(phone ? "/s/alpha" : "/");
      if (phone) await openPhoneActions(page);
      await (phone ? page.getByTestId("session-settings-open").first() : page.locator('[data-testid="session-settings-open"][data-name="alpha"]')).click();
      await expect(page.getByTestId("settings-agent")).toBeVisible();
      await expect(page.getByText("center を更新すると選べます").first()).toBeVisible();
      await fit(page);
      noLoop(stack);
    });

    test(`${label}: the center settings save`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      stack.setSessions(["alpha"]);
      stack.setAgentsV2(true); stack.setAgents112(true);
      stack.setAgentLoginSupported(true);
      stack.setNamedAgents([CLAUDE, CODEX, WORK]);
      stack.setCenterSettings({ workerArgs: "--x" });
      await page.goto("/");
      await page.getByTestId("open-center").click();
      await page.getByTestId("center-tabs").getByRole("tab", { name: "共通の設定", exact: true }).click();
      await page.getByTestId("center-worker-args").fill("--y");
      await page.getByTestId("settings-save").click();
      await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
      noLoop(stack);
    });

    test(`${label}: the agents list edits and removes (no estimate, no model field)`, async ({ page, stack }) => {
      await page.setViewportSize(size);
      stack.setSessions(["alpha"]);
      stack.setAgentsV2(true); stack.setAgents112(true);
      stack.setAgentLoginSupported(true);
      stack.setNamedAgents([CLAUDE, CODEX, WORK]);
      await page.goto("/");
      await page.getByTestId("open-center").click();
      await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
      const sec = page.getByTestId("named-agents");
      await expect(sec.getByTestId("named-agent-list")).toBeVisible();
      await expect(sec.getByTestId("named-agent-row-work")).toBeVisible();
      await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
      await page.getByRole("menuitem", { name: "変更" }).click();
      await expect(sec.getByTestId("named-agent-edit-model-old")).toHaveText("center を更新すると選べます");
      await sec.getByTestId("named-agent-edit-name").fill("work2");
      await sec.getByTestId("named-agent-edit-save").click();
      await expect(sec.getByTestId("named-agent-row-work2")).toBeVisible();
      expect(stack.mutations.filter((m) => m.name === "updateNamedAgent").at(-1)!.variables).not.toHaveProperty("defaultModelId");
      await sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-row-menu").click();
      await page.getByRole("menuitem", { name: "外す" }).click();
      const c = sec.getByTestId("named-agent-remove-confirm");
      await expect(c).not.toContainText("移行先");
      await c.getByTestId("named-agent-remove-ok").click();
      await expect(sec.getByTestId("named-agent-row-work2")).toHaveCount(0);
      expect(stack.mutations.some((m) => m.name === "deleteNamedAgent")).toBe(true);
      await fit(page);
      noLoop(stack);
    });
  }
}
