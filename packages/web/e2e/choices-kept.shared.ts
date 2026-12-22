import type { Page, Route } from "@playwright/test";
import { MODEL_AGENTS, MODEL_KINDS } from "../../ui/e2e/agent-model.shared";
import { REMOTE_SERVERS } from "../../ui/e2e/session-remote-agent.shared";
import { test, expect, openPhoneActions } from "./fixtures";
import type { Stack } from "./stack";

// What the user picked is neither dropped nor saved as something else without a word (#13 #43): a late answer, another screen's change, a lost
// connection, a question that was about the choice before.
const isOp = (r: Route, op: string) => (r.request().postData() ?? "").includes(op);
const gqlError = (r: Route, message: string, code: string) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: null, errors: [{ message, extensions: { code } }] }) });

export function choicesKeptTests() {
  test.afterEach(({ stack }) => {
    stack.center.tools.delete("agent_list");
    Object.assign(stack.remote, { servers: null, selections: {}, setError: null, serversError: null, setRequests: [], serversReads: 0 });
  });
  const center = (stack: Stack) => {
    stack.setAgentsV2(true);
    stack.setAgents112(true);
    stack.setAgentsModel(true);
    stack.center.tools.set("agent_list", MODEL_KINDS);
    stack.setNamedAgents([{ ...MODEL_AGENTS[0]!, defaultModelId: "sonnet", defaultModelUsable: true }]);
  };
  const add = async (page: Page, stack: Stack) => {
    center(stack);
    stack.setSessions(["alpha"]);
    await page.goto("/");
    await page.getByTestId("open-add-session").click();
    const dlg = page.getByTestId("add-dialog");
    await dlg.getByTestId("add-name").fill("made1");
    await dlg.getByTestId("add-folder").fill("/work/made1");
    return dlg;
  };
  const settings = async (page: Page, name: string) => {
    await page.goto(`/s/${name}`);
    if (page.viewportSize()!.width < 1024) await openPhoneActions(page);
    await page.locator(`[data-testid="session-settings-open"][data-name="${name}"]`).first().click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-model-input-select")).toBeVisible();
    return dlg;
  };

  test("add: the agent's default model left as it is goes as the default (no model), a picked one goes with it", async ({ page, stack }) => {
    const dlg = await add(page, stack);
    await expect(dlg.getByTestId("add-model-select")).toHaveValue("sonnet");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    const made = stack.mutations.filter((m) => m.name === "createSession").at(-1)!.variables;
    expect(made.agentId).toBe("claude");
    expect(made.model ?? null).toBeNull();
  });

  test("add: the model lists could not be read: not called an old center", async ({ page, stack }) => {
    await page.route("**/graphql**", (r) => (isOp(r, "query AgentModels") ? r.abort("connectionfailed") : r.fallback()));
    const dlg = await add(page, stack);
    await expect(dlg.getByTestId("add-model")).toContainText("モデルの一覧を読めませんでした");
    await expect(dlg).not.toContainText("center が古い");
    await expect(dlg).not.toContainText("Failed");
  });

  test("add: the session was made but its model was not set: said after the dialog closed", async ({ page, stack }) => {
    await page.route("**/graphql**", (r) => {
      if (isOp(r, "mutation CreateSession") && isOp(r, "$model")) return gqlError(r, 'Unknown argument "model" on field "Mutation.createSession".', "GRAPHQL_VALIDATION_FAILED");
      if (isOp(r, "setSessionModel(")) return gqlError(r, "記録を書けない", "OPERATION_FAILED");
      return r.fallback();
    });
    const dlg = await add(page, stack);
    await dlg.getByTestId("add-model-select").selectOption("opus");
    await dlg.getByTestId("add-create").click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText("モデルは設定できませんでした").first()).toBeVisible();
  });

  test("settings: the question to interrupt is about the choice it was asked for: another choice takes it away", async ({ page, stack }) => {
    center(stack);
    stack.center.tools.set("session_list", [{ name: "busy", state: "connected", activity: "working", model: null }]);
    const dlg = await settings(page, "busy");
    const sel = dlg.getByTestId("settings-model-input-select");
    await sel.selectOption("sonnet");
    await dlg.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-confirm")).toBeVisible();
    await sel.selectOption("opus");
    await expect(dlg.getByTestId("settings-model-confirm")).toHaveCount(0);
    await dlg.getByTestId("settings-model-save").click();
    await dlg.getByTestId("settings-model-confirm-ok").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("Opus");
    expect(stack.mutations.filter((m) => m.name === "setSessionModel").map((m) => m.variables.model)).toEqual(["opus"]);
  });

  test("settings: the connection is lost while the model is saved: the choice stays, saving again works", async ({ page, stack }) => {
    center(stack);
    stack.center.tools.set("session_list", [{ name: "cut", state: "connected", model: null }]);
    const dlg = await settings(page, "cut");
    const sel = dlg.getByTestId("settings-model-input-select");
    await sel.selectOption("opus");
    await page.route("**/graphql**", (r) => (isOp(r, "setSessionModel(") ? r.abort("connectionfailed") : r.fallback()));
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-error")).toHaveText("center につながらず、保存できたか分かりません。もう一度保存してください");
    await expect(sel).toHaveValue("opus");
    await page.unroute("**/graphql**");
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-done")).toContainText("Opus");
    await expect(dlg.getByTestId("settings-model-error")).toHaveCount(0);
  });

  test("agents: another screen changed the model while the form was open: saving the name does not put the old model back", async ({ page, stack }) => {
    center(stack);
    stack.setAgentLoginSupported(true);
    await page.goto("/");
    await page.getByTestId("open-center").click();
    await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
    const sec = page.getByTestId("named-agents");
    const row = sec.getByTestId("named-agent-row-claude");
    await row.getByTestId("named-agent-row-menu").click();
    await page.getByRole("menuitem", { name: "変更" }).click();
    await expect(sec.getByTestId("named-agent-edit-model-select")).toHaveValue("sonnet");
    const read = page.waitForResponse((r) => (r.request().postData() ?? "").includes("query NamedAgents"));
    stack.setAgent("claude", { defaultModelId: "opus" });
    await stack.pushSessionsEvent("created", "other"); // the list is read again
    await read;
    await sec.getByTestId("named-agent-edit-name").fill("claude2");
    await sec.getByTestId("named-agent-edit-save").click();
    await expect(sec.getByTestId("named-agent-row-claude2").getByTestId("named-agent-row-model")).toContainText("Opus");
    const sent = stack.mutations.filter((m) => m.name === "updateNamedAgent").at(-1)!.variables;
    expect(sent.name).toBe("claude2");
    expect(sent.defaultModelId ?? null).toBeNull();
  });

  test("remote: an answer asked for before the save does not put the old choice back", async ({ page, stack }) => {
    center(stack);
    stack.center.tools.set("session_list", [{ name: "late", state: "connected" }]);
    stack.remote.servers = structuredClone(REMOTE_SERVERS) as never;
    stack.remote.selections = { late: [{ server: "srv2", pluginId: "claude", modelId: "haiku", state: "usable", message: null }] };
    const sec = (await settings(page, "late")).getByTestId("settings-remote-agent");
    await expect(sec.getByTestId("settings-remote-agent-row-srv2")).toBeVisible();
    // a re-read starts (another screen's change): its answer, taken now, is held
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let taken!: () => void;
    const asked = new Promise<void>((r) => (taken = r));
    let once = true;
    await page.route("**/graphql**", async (r) => {
      if (!once || !isOp(r, "query SessionRemoteAgents")) return r.fallback();
      once = false;
      const old = await r.fetch();
      taken();
      await held;
      return r.fulfill({ response: old });
    });
    await stack.pushSessionsEvent("changed", "late");
    await asked;
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("claude");
    // the list is read again after the save: that newer answer is in before the held one is let go
    const isRead = (r: { request(): { postData(): string | null } }) => (r.request().postData() ?? "").includes("query SessionRemoteAgents");
    const newer = page.waitForResponse(isRead);
    await sec.getByTestId("settings-remote-agent-save").click();
    await expect(sec.getByTestId("settings-remote-agent-row-srv1")).toBeVisible();
    await (await newer).finished();
    const landed = page.waitForResponse(isRead);
    release();
    await (await landed).finished();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(sec.getByTestId("settings-remote-agent-row-srv1")).toBeVisible();
    await expect(sec.getByTestId("settings-remote-agent-row-srv2")).toBeVisible();
  });

  test("remote: an agent whose model list is empty says so (not an empty list to choose from)", async ({ page, stack }) => {
    center(stack);
    stack.center.tools.set("session_list", [{ name: "nomodel", state: "connected" }]);
    stack.remote.servers = [{ ...REMOTE_SERVERS[0]!, agents: [{ pluginId: "claude", defaultModelId: null, models: [] }] }] as never;
    const sec = (await settings(page, "nomodel")).getByTestId("settings-remote-agent");
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("claude");
    await expect(sec.getByTestId("settings-remote-agent-picker-model")).toContainText("選べるモデルがありません");
    await expect(sec).not.toContainText("モデルを選ぶと保存できる");
    await expect(sec.getByTestId("settings-remote-agent-save")).toBeDisabled();
  });
}
