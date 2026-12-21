// #43: the remaining scenes of the remote agent section: the keyboard, independence from the local agent / model,
// what a Server does not report, a change told by sessionsChanged, and the widths (no overflow).
import type { Page } from "@playwright/test";

import { arrowsMoveSelects, chooseByKeyboard } from "../../ui/e2e/select-keyboard.shared";
import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  remoteAgentServers: { name: string; agents: { pluginId: string }[] | null }[] | null;
  remoteSelections: Record<string, unknown[]>;
  remoteSetError: string | null;
  setRemoteRequests: Record<string, unknown>[];
  setModelRequests: unknown[];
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

test.describe("session remote agent: more scenes (#43)", () => {
  test.use({ seed: boardSeed });

  test("keyboard only: pick the server, agent, model and save", async ({ page }) => {
    const arrows = await arrowsMoveSelects(page);
    await page.goto("/");
    const dlg = await open(page, "rk1");
    const sec = dlg.getByTestId("settings-remote-agent");
    await chooseByKeyboard(page, expect, sec.getByTestId("settings-remote-agent-server"), { arrows, downs: 1, value: "srv1", label: "srv1" });
    await sec.getByTestId("settings-remote-agent-picker-agent").focus();
    await page.keyboard.type("codex");
    await expect(sec.getByTestId("settings-remote-agent-picker-agent")).toHaveValue("codex");
    await sec.getByTestId("settings-remote-agent-picker-model-select").focus();
    await page.keyboard.type("GPT");
    await expect(sec.getByTestId("settings-remote-agent-save")).toBeEnabled();
    await sec.getByTestId("settings-remote-agent-save").focus();
    await page.keyboard.press("Enter");
    await expect(sec.getByTestId("settings-remote-agent-state-srv1")).toContainText("使える");
  });

  test("saving the remote choice sends no local agent / model mutation", async ({ page }) => {
    await page.goto("/");
    const dlg = await open(page, "rk2");
    const sec = dlg.getByTestId("settings-remote-agent");
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv2");
    await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("claude");
    await sec.getByTestId("settings-remote-agent-save").click();
    await expect(sec.getByTestId("settings-remote-agent-done")).toBeVisible();
    expect(await withMock(page, (m) => m.setRemoteRequests.length)).toBe(1);
    expect(await withMock(page, (m) => m.setModelRequests.length)).toBe(0);
  });

  test("saving the local model sends no remote mutation (the reverse direction)", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    const dlg = await open(page, "rk2b");
    await dlg.getByTestId("settings-model-input-select").selectOption("sonnet");
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-current")).toContainText("sonnet");
    expect(await withMock(page, (m) => m.setModelRequests.length)).toBe(1);
    expect(await withMock(page, (m) => m.setRemoteRequests.length)).toBe(0);
  });

  test("an agent the server does not report (jai) is not offered; one it reports is", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      const s = m.remoteAgentServers?.find((x) => x.name === "srv2");
      (s!.agents as unknown[]).push({ pluginId: "jai", defaultModelId: "j1", models: [{ modelId: "j1", label: "J1" }] });
    });
    const dlg = await open(page, "rk3");
    const sec = dlg.getByTestId("settings-remote-agent");
    const jai = sec.getByTestId("settings-remote-agent-picker-agent").locator("option[value=jai]");
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
    await expect(sec.getByTestId("settings-remote-agent-picker-agent").locator("option[value=claude]")).toHaveCount(1);
    await expect(jai).toHaveCount(0);
    await sec.getByTestId("settings-remote-agent-server").selectOption("srv2");
    await expect(jai).toHaveCount(1);
  });

  test("sessionsChanged replaces the saved choice and its state without a re-read", async ({ page }) => {
    await page.goto("/");
    const dlg = await open(page, "rk4");
    const sec = dlg.getByTestId("settings-remote-agent");
    await expect(sec.getByTestId("settings-remote-agent-none")).toBeVisible();
    await withMock(page, (m) => { m.remoteSelections.rk4 = [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "usable", message: null }]; });
    await withMock(page, (m) => m.centerSessionsChanged("changed", "rk4"));
    await expect(sec.getByTestId("settings-remote-agent-state-srv1")).toContainText("使える");
    await withMock(page, (m) => { m.remoteSelections.rk4 = [{ server: "srv1", pluginId: "claude", modelId: "sonnet", state: "unreachable", message: "[unreachable] srv1 の server-info の答えが無い" }]; });
    await withMock(page, (m) => m.centerSessionsChanged("changed", "rk4"));
    await expect(sec.getByTestId("settings-remote-agent-state-srv1")).toHaveText("server の応答を確かめられません。動いているか確かめてください");
  });

  test("no agents on the server / a server with an unknown list", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => {
      m.remoteAgentServers = [
        { name: "empty1", agents: [], state: "known" } as never,
        { name: "mute1", agents: null, state: "unknown" } as never,
      ];
    });
    const dlg = await open(page, "rk5");
    const sec = dlg.getByTestId("settings-remote-agent");
    await sec.getByTestId("settings-remote-agent-server").selectOption("empty1");
    await expect(sec.getByTestId("settings-remote-agent-server-note")).toHaveText("この server に、選べるエージェントがありません");
    await sec.getByTestId("settings-remote-agent-server").selectOption("mute1");
    await expect(sec.getByTestId("settings-remote-agent-server-note")).toHaveText("server の応答を確かめられません。動いているか確かめてください");
    await expect(sec.getByTestId("settings-remote-agent-pick-first")).toHaveCount(0);
  });

  for (const width of [1280, 390, 320]) {
    test(`layout at ${width}px: no overflow, nothing cut`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await withMock(page, (m) => {
        m.remoteSelections.rl1 = [
          { server: "srv1", pluginId: "claude", modelId: "sonnet", state: "usable", message: null },
          { server: "srv2", pluginId: "claude", modelId: "a-very-long-model-identifier-that-goes-on", state: "unknown-model", message: "[unknown-model] srv2 にそのモデルは無い。モデルの一覧を読み直してから選び直す" },
          { server: "old1", pluginId: "claude", modelId: "x", state: "unsupported-server", message: null },
        ];
      });
      const dlg = await open(page, "rl1");
      const sec = dlg.getByTestId("settings-remote-agent");
      await sec.scrollIntoViewIfNeeded();
      await sec.getByTestId("settings-remote-agent-server").selectOption("srv1");
      await sec.getByTestId("settings-remote-agent-picker-agent").selectOption("codex");
      const over = await sec.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const bad = [...el.querySelectorAll("*")].filter((c) => {
          const r = c.getBoundingClientRect();
          return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1);
        });
        return { scroll: el.scrollWidth - el.clientWidth, bad: bad.map((c) => c.tagName + "." + c.className.toString().slice(0, 40)) };
      });
      expect(over.scroll).toBeLessThanOrEqual(1);
      expect(over.bad).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await sec.screenshot({ path: `${SHOT_DIR}/remote-agent-${width}.png` });
    });
  }
});
