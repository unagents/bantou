// The default-model choice of the agents screen (#12). One set of expectations for the desktop (mock IPC) and the web (fake center, PC and phone width):
// each side gives `open` (the screen in a center with / without the model fields), `setFail`, `setDelay` and `ops`.
// ui has no @playwright/test dependency: the Playwright types are written by shape (each side's own Page / Locator fit them).
/* eslint-disable @typescript-eslint/no-explicit-any */
type Locator = any;
type Page = { screenshot(options: { path: string }): Promise<unknown>; [method: string]: any };

const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0, color: "indigo" };
export const MODEL_AGENTS = [
  { ...base, id: "claude", name: "claude", kind: "claude", loginHome: "TERMINAL", isNewSessionDefault: true, defaultModelId: "opus", defaultModelUsable: true },
  { ...base, id: "a2", name: "work", kind: "claude", color: "sky", isNewSessionDefault: false, defaultModelId: "gone", defaultModelUsable: false },
  { ...base, id: "a3", name: "codex", kind: "codex", isNewSessionDefault: false, defaultModelId: null, defaultModelUsable: null },
];
export const MODEL_KINDS = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" }, models: [{ id: "sonnet", label: "Sonnet" }, { id: "opus", label: "Opus" }], recommendedModelId: "sonnet", catalogAvailable: true, catalogReason: null },
  { id: "codex", label: "Codex", available: true, reason: null, capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" }, models: [], recommendedModelId: null, catalogAvailable: false, catalogReason: "モデルの一覧を取れない" },
];

export type ModelEnv = {
  page: Page;
  /** The agents tab is open; `model` false = a center older than the model choice. Returns the section. */
  open(model: boolean): Promise<Locator>;
  /** The next add / edit / default is refused with this message (and `agentCode`). */
  setFail(message: string, agentCode: string | null): Promise<void>;
  /** How long the agent requests take. */
  setDelay(ms: number): Promise<void>;
  /** The variables of each request of that kind, in order. */
  ops(kind: "create" | "update" | "setDefault"): Promise<Record<string, unknown>[]>;
};
// the two sides' `expect` has its own type; the cases only need the call shape
/* eslint-disable @typescript-eslint/no-explicit-any */
// `T` registers a case with the side's own `test` (fixtures must be destructured there) and hands over its env.
export function agentModelTests(T: (title: string, fn: (e: ModelEnv) => Promise<void>) => void, expect: any, shot: (name: string) => string) {
  const shotOf = async (page: Page, name: string) => void (await page.screenshot({ path: shot(name) }));

  T("add: no model chosen at first, 追加 is off until one is chosen; the recommended one is marked", async ({ page, open, ops }) => {
    const sec = await open(true);
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-next").click();
    const sel = page.getByTestId("wizard-model-select");
    await expect(sel).toHaveValue("");
    await expect(page.getByTestId("wizard-save")).toBeDisabled();
    await expect(page.getByTestId("wizard-model-needed")).toBeVisible();
    await expect(sel.locator("option", { hasText: "Sonnet（推奨）" })).toHaveCount(1);
    await page.getByTestId("wizard-name").fill("fresh");
    await sel.selectOption("opus");
    await expect(page.getByTestId("wizard-save")).toBeEnabled();
    await shotOf(page, "agent-model-add");
    await page.getByTestId("wizard-save").dblclick();
    await expect(page.getByTestId("add-agent-wizard")).toHaveAttribute("data-step", "login");
    const creates = await ops("create");
    expect(creates).toHaveLength(1);
    expect(creates[0]!.defaultModelId).toBe("opus");
  });

  T("add: a kind without a list cannot be chosen and says why", async ({ page, open }) => {
    const sec = await open(true);
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-kind-codex").click();
    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("wizard-model-unavailable")).toContainText("モデルの一覧を取れない");
    await expect(page.getByTestId("wizard-save")).toBeDisabled();
  });

  T("add: a refusal comes back with a short Japanese text and nothing is lost", async ({ page, open, setFail }) => {
    const sec = await open(true);
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("wizard-name").fill("fresh");
    await page.getByTestId("wizard-model-select").selectOption("opus");
    await setFail("x", "unknown_model");
    await page.getByTestId("wizard-save").click();
    await expect(page.getByTestId("wizard-error")).toHaveText("そのモデルは選べません。選び直してください");
    await expect(page.getByTestId("wizard-save")).toBeEnabled();
  });

  T("edit: a model not in the list / undecided says so; saving only the name sends no model; picking sends it", async ({ page, open, ops }) => {
    const sec = await open(true);
    const row = sec.getByTestId("named-agent-row-work");
    await expect(row.getByTestId("named-agent-row-model")).toContainText("一覧に無い");
    await row.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await expect(sec.getByTestId("named-agent-edit-model-notice")).toContainText("選び直してください");
    await shotOf(page, "agent-model-edit");
    await sec.getByTestId("named-agent-edit-name").fill("work2");
    await sec.getByTestId("named-agent-edit-save").click();
    await expect(sec.getByTestId("named-agent-row-work2")).toBeVisible();
    let up = await ops("update");
    expect(up).toHaveLength(1);
    expect("defaultModelId" in up[0]!).toBe(false);
    await sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await sec.getByTestId("named-agent-edit-model-select").selectOption("sonnet");
    await sec.getByTestId("named-agent-edit-save").click();
    await expect(sec.getByTestId("named-agent-row-work2").getByTestId("named-agent-row-model")).toContainText("Sonnet");
    up = await ops("update");
    expect(up[1]!.defaultModelId).toBe("sonnet");
  });

  T("set default: the mark moves, the button of the default row is off, a double press is one request, a failure restores", async ({ page, open, ops, setFail, setDelay }) => {
    const sec = await open(true);
    await expect(sec.getByTestId("named-agents-default-select")).toHaveCount(0);
    await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-set-default")).toBeDisabled();
    await shotOf(page, "agent-model-list");
    await setFail("x", null);
    const work = sec.getByTestId("named-agent-row-work");
    await work.getByTestId("named-agent-row-set-default").click();
    await expect(sec.getByTestId("named-agents-default-error")).toBeVisible();
    await expect(sec.getByTestId("named-agent-row-claude").getByTestId("named-agent-row-default")).toBeVisible();
    const before = (await ops("setDefault")).length;
    await setDelay(300);
    await work.getByTestId("named-agent-row-set-default").dblclick({ force: true });
    await expect(work.getByTestId("named-agent-row-default")).toBeVisible();
    await expect(work.getByTestId("named-agent-row-set-default")).toBeDisabled();
    // the refused one and the double press (one request)
    expect((await ops("setDefault")).length - before).toBe(1);
  });

  T("an older center (no model fields): the model field says to update; add / edit / default still work", async ({ page, open }) => {
    const sec = await open(false);
    await expect(sec.getByTestId("named-agent-list")).toBeVisible();
    await sec.getByTestId("named-agent-add").click();
    await page.getByTestId("wizard-next").click();
    await expect(page.getByTestId("wizard-model-old")).toHaveText("center を更新すると選べます");
    await page.getByTestId("wizard-name").fill("fresh");
    await page.getByTestId("wizard-save").click();
    await expect(page.getByTestId("add-agent-wizard")).toHaveAttribute("data-step", "login");
    await page.getByTestId("wizard-close-login").click();
    const row = sec.getByTestId("named-agent-row-work");
    await row.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await expect(sec.getByTestId("named-agent-edit-model-old")).toBeVisible();
    await sec.getByTestId("named-agent-edit-save").click();
    await row.getByTestId("named-agent-row-set-default").click();
    await expect(row.getByTestId("named-agent-row-default")).toBeVisible();
  });
}
