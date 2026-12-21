import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions } from "./fixtures";
import type { Stack } from "./stack";

// #94: JAI reads the additional instructions again on every start (a restart applies them to the same conversation),
// the same checks as the desktop's e2e/jai-instructions.spec.ts. A center that still reports the old capability keeps the old note.
const JAI_CAPS = { label: "JAI", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "every-launch" };
const JAI_OLD_CAPS = { ...JAI_CAPS, instructions: "frozen-at-conversation-start" };
const CLAUDE = { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } };
const jaiKind = (caps: Record<string, unknown>) => ({ id: "jai", label: "JAI", available: true, reason: null, capabilities: caps, login: false });
const RESTART_NOTE = "次回起動から適用。再起動で今の会話に反映";
const FROZEN_NOTE = "変えた内容は、次の新しい会話から効きます";
const INST = "常に日本語で答える\n2 行目";

const sent = (stack: Stack, name: string) => stack.mutations.filter((m) => m.name === name).map((m) => m.variables);
const sentInstructions = (stack: Stack) => sent(stack, "updateSessionSettings").map((v) => (v.settings as { instructions?: string | null } | undefined)?.instructions ?? "");

/** Lists one JAI session with the given capabilities and opens the page it is reached from. */
async function list(page: Page, stack: Stack, phone: boolean, name: string, caps: Record<string, unknown>) {
  stack.center.tools.set("session_list", [{ name, state: "connected", agent: "jai", agentId: "jai", agentName: "jai", activity: "idle", capabilities: caps }]);
  stack.center.tools.set("agent_list", [CLAUDE, jaiKind(caps)]);
  await page.goto(phone ? `/s/${name}` : "/");
}
async function openSettings(page: Page, phone: boolean, name: string) {
  if (phone) await openPhoneActions(page);
  await (phone ? page.getByTestId("session-settings-open").first() : page.locator(`[data-testid="session-settings-open"][data-name="${name}"]`)).click();
  await expect(page.getByTestId("settings-instructions")).toBeVisible();
}

export function jaiInstructionsTests(phone: boolean) {
  const w = phone ? "phone" : "pc";

  test("#94 JAI: the add dialog shows the restart note, and the instructions go with createSession", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.center.tools.set("agent_list", [CLAUDE, jaiKind(JAI_CAPS)]);
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await dlg.getByTestId("add-agent").getByText("JAI", { exact: true }).click();
    await expect(dlg.getByTestId("add-instructions-note")).toHaveText(RESTART_NOTE);
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveCount(0);
    await dlg.getByTestId("add-name").fill(`jai-new-${w}`);
    await dlg.getByTestId("add-folder").fill("/work/jai-new");
    await dlg.getByTestId("add-instructions").fill(INST);
    await dlg.getByTestId("add-create").click();
    await expect.poll(() => sent(stack, "createSession").length).toBeGreaterThan(0);
    expect(sent(stack, "createSession").at(-1)).toMatchObject({ name: `jai-new-${w}`, settings: { instructions: INST } });
  });

  test("#94 JAI: save keeps the session running; 保存して再起動 saves then restarts the same session; clearing saves an empty value", async ({ page, stack }) => {
    const name = `jai-s-${w}`;
    await list(page, stack, phone, name, JAI_CAPS);
    // plain save: stored, no restart
    await openSettings(page, phone, name);
    await expect(page.getByTestId("settings-instructions-note")).toHaveText(RESTART_NOTE);
    await expect(page.getByTestId("settings-frozen-note")).toHaveCount(0);
    await page.getByTestId("settings-instructions").fill(INST);
    await page.getByTestId("settings-save").click();
    await expect.poll(() => sentInstructions(stack)).toEqual([INST]);
    await expect(page.getByTestId("settings-instructions")).toBeHidden();
    expect(sent(stack, "restartSession")).toEqual([]);
    // save and restart: the save first, then the restart of the same name
    await openSettings(page, phone, name);
    await expect(page.getByTestId("settings-instructions")).toHaveValue(INST);
    await page.getByTestId("settings-instructions").fill(`${INST}\n3 行目`);
    await expect(page.getByTestId("settings-restart")).toHaveText("保存して再起動");
    await page.getByTestId("settings-restart").click();
    await expect.poll(() => sent(stack, "restartSession")).toEqual([{ name }]);
    expect(sentInstructions(stack)).toEqual([INST, `${INST}\n3 行目`]);
    const order = stack.mutations.map((m) => m.name).filter((n) => n === "updateSessionSettings" || n === "restartSession");
    expect(order).toEqual(["updateSessionSettings", "updateSessionSettings", "restartSession"]);
    await expect(page.getByTestId("settings-instructions")).toBeHidden();
    // cleared: an empty value is sent, and nothing of the old text comes back
    await openSettings(page, phone, name);
    await page.getByTestId("settings-instructions").fill("");
    await page.getByTestId("settings-restart").click();
    await expect.poll(() => sent(stack, "restartSession").length).toBe(2);
    expect(sentInstructions(stack).at(-1)).toBe("");
    await expect(page.getByTestId("settings-instructions")).toBeHidden();
    await openSettings(page, phone, name);
    await expect(page.getByTestId("settings-instructions")).toHaveValue("");
  });

  test("#94 JAI: an older center's JAI (frozen capability) keeps the next-new-conversation note", async ({ page, stack }) => {
    const name = `jai-old-${w}`;
    await list(page, stack, phone, name, JAI_OLD_CAPS);
    await openSettings(page, phone, name);
    await expect(page.getByTestId("settings-frozen-note")).toHaveText(FROZEN_NOTE);
    await expect(page.getByTestId("settings-instructions-note")).toHaveCount(0);
  });
}
