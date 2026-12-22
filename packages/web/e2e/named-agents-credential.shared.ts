import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { Stack } from "./stack";
import { drawn, setVisual } from "./viewport-fit.shared";

// U2 (0.1.111, named-agents.md A.4・A.8): pasting a credential and the first run on the web, at PC and phone width
// (the same checks as the desktop's e2e/named-agents-credential.spec.ts and named-agents-first-run.spec.ts).
const base = { path: null, version: null, versionReason: null, warning: null, login: "NONE", isDefault: false, sessions: [], sessionCount: 0 };
const AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", login: "OK", loginHome: "TERMINAL" },
  { ...base, id: "a2", name: "work", kind: "claude" },
];
// not a real token: the shape only
const FAKE = "sk-ant-oat01-" + "e2eFAKE".repeat(8);

function seed(stack: Stack, named: Record<string, unknown>[]) {
  stack.setSessions(["alpha"]);
  stack.setAgentsV2(true);
  stack.setAgentLoginSupported(true);
  stack.setNamedAgents(named);
}
async function openAgents(page: Page) {
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  const sec = page.getByTestId("named-agents");
  await expect(sec.getByTestId("named-agent-list")).toBeVisible();
  return sec;
}

export function namedAgentsCredentialTests(phone: boolean) {
  test("credential: pasted once, the field empties when it is sent, a refusal says why, and the value stays nowhere", async ({ page, stack }) => {
    seed(stack, AGENTS);
    await page.goto("/");
    const sec = await openAgents(page);
    const row = sec.getByTestId("named-agent-row-work");
    await row.getByTestId("named-agent-row-login-button").click();
    await row.getByTestId("agent-login-method-paste").click();
    const input = row.getByTestId("agent-credential-input");
    await expect(input).toHaveAttribute("type", "password");
    stack.setAgentCredentialHold(true);
    stack.setAgentCredentialResult({ ok: false, reason: "token が無効" });
    await input.fill(FAKE);
    await row.getByTestId("agent-credential-submit").dblclick();
    await expect(row.getByTestId("agent-credential-checking")).toBeVisible();
    await expect(input).toHaveValue("");
    await expect(row.getByTestId("agent-credential-submit")).toBeDisabled();
    stack.setAgentCredentialHold(false);
    await expect(row.getByTestId("agent-credential-error")).toHaveText("ログインできなかった: token が無効");
    await expect(input).toHaveValue("");
    stack.setAgentCredentialResult({ ok: true, reason: null });
    await input.fill(FAKE);
    await row.getByTestId("agent-credential-submit").click();
    await expect(row.getByTestId("agent-credential-done")).toHaveText("ログインできた");
    // http/1.1: the list is read again instead of one more stream; it follows all the same
    await expect(row.getByTestId("named-agent-row-login")).toHaveText("ログイン済み（操作は不要）");
    expect(stack.mutations.filter((m) => m.name === "submitAgentCredential").map((m) => m.variables)).toEqual([
      { agentId: "a2", credentialLength: FAKE.length },
      { agentId: "a2", credentialLength: FAKE.length },
    ]);
    const held = await page.evaluate((v) => [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].some((t) => t.includes(v)), FAKE);
    expect(held).toBe(false);
    expect(JSON.stringify(stack.center.log)).not.toContain(FAKE);
  });

  test("the first run: 0 agents opens the wizard; closed, a note stays and a session cannot be added; an agent added elsewhere takes the note away", async ({ page, stack }) => {
    seed(stack, []);
    await page.clock.install();
    await page.goto("/");
    const wiz = page.getByTestId("add-agent-wizard");
    await expect(wiz).toHaveAttribute("data-step", "kind");
    await wiz.getByTestId("wizard-cancel").click();
    await expect(page.getByTestId("first-run-note")).toBeVisible();
    await expect(page.getByTestId("open-add-session")).toBeDisabled();
    stack.setNamedAgents([AGENTS[1]!]);
    await page.clock.fastForward(16_000); // the list is read every 15 s while it is empty
    await expect(page.getByTestId("first-run-note")).toHaveCount(0);
    await expect(page.getByTestId("open-add-session")).toBeEnabled();
    await expect(wiz).toHaveCount(0);
  });

  test("the first run does not show while the list cannot be read, with an old center, or with agents", async ({ page, stack }) => {
    for (const named of [AGENTS, null]) {
      stack.setSessions(["alpha"]);
      stack.setAgentsV2(named !== null);
      stack.setNamedAgents(named);
      await page.goto("/");
      await expect(page.locator('[data-testid="side-row"],[data-testid="session-row"]').or(page.getByText("alpha")).first()).toBeVisible();
      await page.waitForTimeout(500);
      await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
      await expect(page.getByTestId("first-run-note")).toHaveCount(0);
    }
  });

  if (phone)
    for (const [w, h, visible] of [[390, 844, 464], [320, 568, 315]] as const) {
      test.describe(`keyboard ${w}x${h}`, () => {
        test.use({ viewport: { width: w, height: h } });
        test("with the on-screen keyboard in, the field and its button stay in the visible part (the wizard and the list)", async ({ page, stack }) => {
          const inView = async (scope: ReturnType<Page["getByTestId"]>, ids: string[]) => {
            await setVisual(page, visible);
            await drawn(page);
            for (const id of ids) {
              const b = (await scope.getByTestId(id).boundingBox())!;
              expect(b.y, id).toBeGreaterThanOrEqual(0);
              expect(b.y + b.height, id).toBeLessThanOrEqual(visible);
              // not under the dialog's header or cut by its edge: the middle of it is what a finger would hit
              expect(await scope.getByTestId(id).evaluate((e) => { const r = e.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!t && (e.contains(t) || t.contains(e)); }), id).toBe(true);
            }
            await setVisual(page, h);
            await drawn(page);
          };
          seed(stack, []);
          await page.goto("/");
          const wiz = page.getByTestId("add-agent-wizard");
          await wiz.getByTestId("wizard-next").click();
          await wiz.getByTestId("wizard-name").click();
          await inView(wiz, ["wizard-name", "wizard-save"]);
          await wiz.getByTestId("wizard-save").click();
          await wiz.getByTestId("agent-login-method-paste").click();
          await wiz.getByTestId("agent-credential-input").click();
          await inView(wiz, ["agent-credential-input", "agent-credential-submit"]);
          await wiz.getByTestId("agent-login-method-browser").click();
          await wiz.getByTestId("agent-login-code").click();
          await inView(wiz, ["agent-login-code", "agent-login-submit"]);
          await wiz.getByTestId("wizard-close-login").click();
          stack.setNamedAgents([...AGENTS, { ...base, id: "a3", name: "last", kind: "codex" }]);
          const sec = await openAgents(page);
          const row = sec.getByTestId("named-agent-row-last");
          await row.getByTestId("named-agent-row-login-button").click();
          await row.getByTestId("agent-login-method-paste").click();
          await row.getByTestId("agent-credential-input").click();
          await inView(row, ["agent-credential-input", "agent-credential-submit"]);
        });
      });
    }

  if (!phone)
    test("http/1.1: with a conversation open, the agents' tab keeps no 6th stream, so a login still goes through", async ({ page, stack }) => {
      seed(stack, AGENTS);
      const streams = new Set<string>();
      page.on("request", (r) => {
        if (r.method() === "POST" && /^subscription/.test(String((r.postDataJSON() as { query?: string } | null)?.query ?? "").trim())) streams.add(String((r.postDataJSON() as { query: string }).query).slice(0, 40));
      });
      await page.goto("/s/alpha");
      await expect(page.getByTestId("conversation-session")).toBeVisible();
      const sec = await openAgents(page);
      const row = sec.getByTestId("named-agent-row-work");
      await row.getByTestId("named-agent-row-login-button").click();
      await row.getByTestId("agent-login-method-browser").click();
      await expect(row.getByTestId("agent-login-url")).toBeVisible({ timeout: 5_000 });
      expect([...streams].filter((s) => s.includes("NamedAgentChanged"))).toEqual([]);
    });
}
