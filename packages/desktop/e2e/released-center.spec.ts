// AP14-31: the desktop screens against a center of the released version (tag v0.1.121). The mock refuses, like the real center, every
// document that does not validate against that schema (e2e/released.ts: checked in Node, over the web package's fixture SDL) and
// the refusals are counted by document. The answers keep the current shapes (the mock answers by operation name).
import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";
import { MAX_REFUSALS_PER_DOCUMENT, useReleasedCenter, type Refused } from "./released";

type Mock = {
  center: { enabled: boolean };
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (r?: string | null, n?: string | null) => void;
  conversations: Record<string, unknown[]>;
  conversationPush: (s: string, b: Record<string, unknown>) => void;
  subscribed: (op: string) => boolean;
  sendMessageRequests: unknown[];
  namedAgents: Record<string, unknown>[] | null;
  namedAgentOps: { op: string; vars: Record<string, unknown> }[];
  createRequests: { agent: unknown; documentHasAgent: boolean }[];
  agentsV2: boolean; agents112: boolean; agentsModel: boolean; centerWithoutModel: boolean;
  calls: { cmd: string; args?: unknown }[];
};
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a), [fn.toString(), arg] as [string, A | undefined]) as Promise<T>;

const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, loginHome: "TERMINAL" };
const CLAUDE = { ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", color: "indigo", isNewSessionDefault: false };
const CODEX = { ...base, id: "codex", name: "codex", kind: "codex", color: "sky", isNewSessionDefault: false };
const WORK = { ...base, id: "a2", name: "work", kind: "claude", path: "/opt/claude", version: "2.1.0", color: "rose", isNewSessionDefault: false };

const KINDS = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" } },
];
/** The center of v0.1.121: agents with colour (0.1.112), no default model, no model on the session. */
const releasedCenter = (page: Page) =>
  withMock(page, (m, { named, kinds }) => { m.center.enabled = true; m.agentsV2 = true; m.agents112 = true; m.agentsModel = false; m.centerWithoutModel = true; m.namedAgents = structuredClone(named) as Record<string, unknown>[]; m.centerAgents = structuredClone(kinds) as Record<string, unknown>[]; }, { named: [CLAUDE, CODEX, WORK], kinds: KINDS });
const putSession = (page: Page, e: Record<string, unknown>) =>
  withMock(page, (m, x) => { m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x }); m.centerSessionsChanged("changed", x.name as string); }, e);
const fit = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test.describe("released center v0.1.121 (AP14-31)", () => {
  test.use({ seed: boardSeed });
  let refused: Refused;
  test.beforeEach(async ({ page }) => { refused = await useReleasedCenter(page); });
  for (const [label, size] of [["1280", { width: 1280, height: 800 }], ["390", { width: 390, height: 800 }], ["320", { width: 320, height: 700 }]] as const) {
    const noLoop = () => {
      console.log(`REFUSED[${label}] ` + JSON.stringify([...refused].map(([k, n]) => [k.slice(0, 60), n])));
      for (const [doc, n] of refused) expect(n, `refused ${n} times: ${doc.slice(0, 90)}`).toBeLessThanOrEqual(MAX_REFUSALS_PER_DOCUMENT);
    };

    test(`${label}: list, open, send, a notice updates the list`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/");
      await releasedCenter(page);
      await withMock(page, (m) => {
        const at = Date.now();
        m.conversations.talk = [{ kind: "user_message", seq: 1, at, data: { text: "最初の発言", from: { kind: "desktop" }, queued: false } }, { kind: "assistant_block", seq: 2, at, data: { messageId: "m1", index: 0, block: "text", text: "最初の応答" } }];
      });
      // the push goes through the open SessionsChanged subscription; wait for it, or a late first list answer can overwrite the session
      await expect.poll(() => withMock(page, (m) => m.subscribed("SessionsChanged"))).toBe(true);
      await putSession(page, { name: "talk", view: "conversation" });
      await expect(sideRow(page, "talk")).toBeVisible();
      await pickSession(page, "talk");
      const main = page.locator('[data-testid=session-main][data-session="talk"]');
      await expect(main.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
      await main.getByTestId("composer-input").filter({ visible: true }).fill("古い center へ");
      await main.getByTestId("composer-input").filter({ visible: true }).press("Enter");
      await expect.poll(() => withMock(page, (m) => m.sendMessageRequests.length)).toBe(1);
      await expect(main.getByText("古い center へ").first()).toBeVisible();
      // a notice from the center updates the list
      await expect.poll(() => withMock(page, (m) => m.subscribed("SessionsChanged"))).toBe(true);
      await putSession(page, { name: "gamma" });
      await expect(sideRow(page, "gamma")).toBeVisible();
      await fit(page);
      noLoop();
    });

    test(`${label}: add a session (no model argument)`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/");
      await releasedCenter(page);
      await page.getByTestId("open-add-session").click();
      const dlg = page.getByTestId("add-dialog");
      await dlg.getByTestId("add-name").fill("made1");
      await dlg.getByTestId("add-named-agent").getByText("codex（Codex）").click();
      await dlg.getByTestId("add-create").click();
      await expect(dlg).toBeHidden();
      await expect(sideRow(page, "made1")).toBeVisible();
      const sent = await withMock(page, (m) => m.createRequests);
      expect(sent.length).toBeGreaterThan(0);
      expect((await withMock(page, (m) => m.calls.filter((c) => c.cmd === "create_session"))).length).toBe(1);
      noLoop();
    });

    test(`${label}: the session's settings: the model says to update, no remote section, other settings save`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/");
      await releasedCenter(page);
      await putSession(page, { name: "alpha", agent: "claude", agentId: "claude", agentName: "claude" });
      await pickSession(page, "alpha");
      await page.locator('[data-testid=session-settings-open][data-name="alpha"]').click();
      const dlg = page.getByTestId("settings-dialog");
      await expect(dlg.getByTestId("settings-model")).toContainText("center を更新すると選べます");
      await expect(page.getByTestId("session-remote-agent")).toHaveCount(0);
      await dlg.getByTestId("settings-instructions").fill("古い center でも保存できる");
      await dlg.getByTestId("settings-save").click();
      await expect(dlg).toBeHidden(); // closes once every changed item is saved (by design)
      await fit(page);
      noLoop();
    });

    test(`${label}: the agents list adds, edits and removes (no estimate, no model field)`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/");
      await releasedCenter(page);
      await page.getByTestId("open-center").click();
      await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
      const sec = page.getByTestId("named-agents");
      await expect(sec.getByTestId("named-agent-row-work")).toBeVisible();
      await sec.getByTestId("named-agent-row-work").getByTestId("named-agent-row-menu").click();
      await page.getByRole("menuitem", { name: "変更" }).click();
      await sec.getByTestId("named-agent-edit-name").fill("work2");
      await sec.getByTestId("named-agent-edit-save").click();
      await expect(sec.getByTestId("named-agent-row-work2")).toBeVisible();
      const ops = await withMock(page, (m) => m.namedAgentOps);
      expect(ops.filter((o) => o.op === "UpdateNamedAgent").at(-1)?.vars).not.toHaveProperty("defaultModelId");
      await sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-row-menu").click();
      await page.getByRole("menuitem", { name: "外す" }).click();
      const c = sec.getByTestId("named-agent-remove-confirm");
      await expect(c).not.toContainText("移行先");
      await c.getByTestId("named-agent-remove-ok").click();
      await expect(sec.getByTestId("named-agent-row-work2")).toHaveCount(0);
      expect((await withMock(page, (m) => m.namedAgentOps)).some((o) => o.op === "DeleteNamedAgent")).toBe(true);
      await fit(page);
      noLoop();
    });
  }

  test("60 s (a fake clock) with the screen open: the refusals do not grow", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    await releasedCenter(page);
    await putSession(page, { name: "alpha" });
    await expect(sideRow(page, "alpha")).toBeVisible();
    await page.clock.runFor(5_000);
    const snap = () => JSON.stringify([...refused]);
    const before = new Map(refused);
    await page.clock.runFor(60_000);
    await page.waitForTimeout(500);
    console.log("REFUSED[60s] before " + JSON.stringify([...before].map(([k, n]) => [k.slice(0, 60), n])) + " after " + JSON.stringify([...refused].map(([k, n]) => [k.slice(0, 60), n])));
    expect(snap()).toBe(JSON.stringify([...before]));
    for (const [doc, n] of refused) expect(n, doc.slice(0, 90)).toBeLessThanOrEqual(MAX_REFUSALS_PER_DOCUMENT);
  });
});
