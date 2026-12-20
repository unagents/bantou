// #43: the remote agent / model of a session's settings (setRemoteAgent / removeRemoteAgent).
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  remoteAgentServers: unknown;
  remoteSelections: Record<string, unknown[]>;
  remoteSetError: string | null;
  setRemoteRequests: Record<string, unknown>[];
};
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const open = async (page: Page, name: string) => {
  await withMock(page, (m, n) => {
    m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", name: n });
    m.centerSessionsChanged("changed", n);
  }, name);
  await page.locator(`[data-testid=session-settings-open][data-name="${name}"]`).click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-model")).toBeVisible();
  return dlg;
};

test.describe("session remote agent (#43)", () => {
  test.use({ seed: boardSeed });

  test("unset, pick server -> agent -> model, save, saved list, other server kept, remove", async ({ page }) => {
    await page.goto("/");
    const dlg = await open(page, "ra1");
    const sec = dlg.getByTestId("settings-remote-agent");
    await expect(sec).toContainText("今までどおり（Claude）");
    // the agent and model cannot be picked before a Server
    await expect(sec.getByTestId("settings-remote-agent-pick-first")).toBeVisible();
    await expect(sec.getByTestId("settings-remote-agent-save")).toBeDisabled();
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("claude");
    // the Server's own default model is shown
    await expect(sec.getByTestId("settings-remote-agent-picker-model-select")).toHaveValue("sonnet");
    await sec.getByTestId("settings-remote-agent-save").click();
    await expect(sec.getByTestId("settings-remote-agent-state-srv1")).toContainText("使える");
    // another Server: pick again; the first one's choice stays
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv2");
    await expect(sec.getByTestId("settings-remote-agent-picker-agent")).toHaveValue("");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("claude");
    await sec.getByTestId("settings-remote-agent-save").click();
    await expect(sec.getByTestId("settings-remote-agent-row-srv1")).toBeVisible();
    await expect(sec.getByTestId("settings-remote-agent-row-srv2")).toBeVisible();
    await expect(sec.getByTestId("settings-remote-agent-model-note")).toHaveCount(0);
    // the local model section is untouched
    await expect(dlg.getByTestId("settings-model")).toBeVisible();
    await sec.getByTestId("settings-remote-agent-remove-srv1").click();
    await expect(sec.getByTestId("settings-remote-agent-row-srv1")).toHaveCount(0);
    await expect(sec.getByTestId("settings-remote-agent-row-srv2")).toBeVisible();
    expect(await withMock(page, (m) => m.setRemoteRequests.length)).toBe(2);
  });

  test("an agent with no default model cannot be saved until a model is picked; an old Server has no list", async ({ page }) => {
    await page.goto("/");
    const dlg = await open(page, "ra2");
    const sec = dlg.getByTestId("settings-remote-agent");
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("codex");
    await expect(sec.getByTestId("settings-remote-agent-save")).toBeDisabled();
    await sec.getByTestId("settings-remote-agent-picker-model-select").selectOption("gpt-5");
    await expect(sec.getByTestId("settings-remote-agent-save")).toBeEnabled();
    await sec.getByTestId("settings-remote-agent-server").selectOption("old1");
    await expect(sec.getByTestId("settings-remote-agent-server-note")).toContainText("古く");
    await expect(sec.getByTestId("settings-remote-agent-picker-agent")).toHaveCount(0);
  });

  test("saved selections show their state and that the launch stops; a failed save shows the reason", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.remoteSelections.ra3 = [
        { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "usable", message: null },
        { server: "srv2", pluginId: "claude", modelId: "x", state: "unknown-model", message: "srv2 にそのモデルは無い" },
        { server: "old1", pluginId: "claude", modelId: "x", state: "unsupported-server", message: null },
      ];
    });
    const dlg = await open(page, "ra3");
    const sec = dlg.getByTestId("settings-remote-agent");
    await expect(sec.getByTestId("settings-remote-agent-state-srv2")).toContainText("モデルが無い");
    await expect(sec.getByTestId("settings-remote-agent-blocked-srv2")).toContainText("この server への起動は止まります");
    await expect(sec.getByTestId("settings-remote-agent-state-old1")).toContainText("古い server で非対応");
    await expect(sec.getByTestId("settings-remote-agent-blocked-srv1")).toHaveCount(0);
    await withMock(page, (m) => { m.remoteSetError = "保存できない"; });
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("codex");
    await sec.getByTestId("settings-remote-agent-picker-model-select").selectOption("gpt-5");
    await sec.getByTestId("settings-remote-agent-save").click();
    await expect(sec.getByTestId("settings-remote-agent-error")).toContainText("保存できない");
  });

  test("an older center without the remote agents: no section, no error", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => { m.remoteAgentServers = null; });
    const dlg = await open(page, "ra4");
    await expect(dlg.getByTestId("settings-remote-agent")).toHaveCount(0);
    await expect(dlg.getByTestId("settings-error")).toHaveCount(0);
  });
});
