import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

// #94: JAI reads the additional instructions again on every start (a restart applies them to the same conversation).
// A center that still reports the old capability (an older host) keeps the "next new conversation" note.

type Mock = {
  centerAgents: Record<string, unknown>[];
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (kind: string, name: string) => void;
  centerSettings: Record<string, Record<string, unknown>>;
  calls: { cmd: string; args?: Record<string, unknown> }[];
  loginCalls: { tool: string; name: string; resume?: boolean }[];
};

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const mock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;

const JAI_CAPS = { label: "JAI", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "every-launch" };
const JAI_OLD_CAPS = { ...JAI_CAPS, instructions: "frozen-at-conversation-start" };
const RESTART_NOTE = "次回起動から適用。再起動で今の会話に反映";
const FROZEN_NOTE = "変えた内容は、次の新しい会話から効きます";
const INST = "常に日本語で答える\n2 行目";

const jaiAvailable = (page: Page, caps: Record<string, unknown>) =>
  mock(page, (m, c) => {
    m.centerAgents.push({ id: "jai", label: "JAI", available: true, reason: null, capabilities: c, login: false });
  }, caps);

const putSession = (page: Page, e: Record<string, unknown>) =>
  mock(page, (m, x) => {
    m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x });
    m.centerSessionsChanged("changed", x.name as string);
  }, e);

const gear = (page: Page, name: string) => page.locator(`[data-testid=session-settings-open][data-name="${name}"]`);
const restarts = (page: Page) => mock(page, (m) => m.loginCalls);
const savedInstructions = (page: Page, name: string) => mock(page, (m, n) => (m.centerSettings[n]?.instructions as string | null | undefined) ?? "", name);

test.describe("#94 JAI additional instructions", () => {
  test.use({ seed: boardSeed });

  test("add dialog: picking JAI shows the restart note (no frozen note), and the instructions go with the create request", async ({ page }) => {
    await page.goto("/");
    await jaiAvailable(page, JAI_CAPS);
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await dlg.getByTestId("add-agent").getByText("JAI", { exact: true }).click();
    await expect(dlg.getByTestId("add-instructions-note")).toHaveText(RESTART_NOTE);
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveCount(0);
    await dlg.getByTestId("add-name").fill("jai-new");
    await dlg.getByTestId("add-instructions").fill(INST);
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    const call = await mock(page, (m) => m.calls.find((c) => c.cmd === "create_session"));
    expect(call?.args).toMatchObject({ name: "jai-new", settings: { instructions: INST } });
  });

  test("settings: save does not stop the running session; 保存して再起動 saves then restarts with resume; clearing saves an empty value", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "jai-s", agent: "jai", capabilities: JAI_CAPS });
    const dlg = page.getByTestId("settings-dialog");
    // plain save: stored, no stop / start
    await gear(page, "jai-s").click();
    await expect(dlg.getByTestId("settings-instructions-note")).toHaveText(RESTART_NOTE);
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveCount(0);
    await dlg.getByTestId("settings-instructions").fill(INST);
    await dlg.getByTestId("settings-save").click();
    await expect(dlg).toBeHidden();
    expect(await savedInstructions(page, "jai-s")).toBe(INST);
    expect(await restarts(page)).toEqual([]);
    // save and restart: the same session name, resume (the conversation goes on)
    await gear(page, "jai-s").click();
    await expect(dlg.getByTestId("settings-instructions")).toHaveValue(INST);
    await dlg.getByTestId("settings-instructions").fill(`${INST}\n3 行目`);
    await expect(dlg.getByTestId("settings-restart")).toHaveText("保存して再起動");
    await dlg.getByTestId("settings-restart").click();
    await expect(dlg).toBeHidden();
    expect(await savedInstructions(page, "jai-s")).toBe(`${INST}\n3 行目`);
    expect(await restarts(page)).toEqual([
      { tool: "rc_stop", name: "jai-s" },
      { tool: "rc_start", name: "jai-s", resume: true },
    ]);
    // cleared: nothing of the old text stays in what the center keeps
    await gear(page, "jai-s").click();
    await dlg.getByTestId("settings-instructions").fill("");
    await dlg.getByTestId("settings-restart").click();
    await expect(dlg).toBeHidden();
    expect(await savedInstructions(page, "jai-s")).toBe("");
    expect((await restarts(page)).length).toBe(4);
    await gear(page, "jai-s").click();
    await expect(dlg.getByTestId("settings-instructions")).toHaveValue("");
  });

  test("an older center's JAI (frozen capability) keeps the next-new-conversation note", async ({ page }) => {
    await page.goto("/");
    await putSession(page, { name: "jai-old", agent: "jai", capabilities: JAI_OLD_CAPS });
    await gear(page, "jai-old").click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-frozen-note")).toHaveText(FROZEN_NOTE);
    await expect(dlg.getByTestId("settings-instructions-note")).toHaveCount(0);
  });

  test("the center-wide settings: no instructions note for a JAI that reads them on every start; an older one keeps it", async ({ page }) => {
    await page.goto("/");
    await jaiAvailable(page, JAI_CAPS);
    await page.getByTestId("open-center").click();
    await page.getByRole("tab", { name: "共通の設定" }).click();
    await expect(page.getByTestId("common-output-style-agent-note")).toHaveText("JAI の session では使えません");
    await expect(page.getByTestId("common-instructions-agent-note")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await mock(page, (m, c) => {
      (m.centerAgents.find((a) => a.id === "jai") as Record<string, unknown>).capabilities = c;
    }, JAI_OLD_CAPS);
    await page.getByTestId("open-center").click();
    await page.getByRole("tab", { name: "共通の設定" }).click();
    await expect(page.getByTestId("common-instructions-agent-note")).toHaveText("JAI の session は、変えた内容が次の新しい会話から効きます");
  });
});
