// #43: the remote agent / model of a session's settings (setRemoteAgent / removeRemoteAgent). The expectations are shared with the web
// (packages/ui/e2e/session-remote-agent.shared.ts); this file is the desktop's mock side. The widths (1280 / 390 / 320) are in it.
import type { Page } from "@playwright/test";

import { remoteAgentTests, REMOTE_SERVERS, type RemoteEnv } from "../../ui/e2e/session-remote-agent.shared";
import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
  remoteAgentServers: unknown;
  remoteSelections: Record<string, unknown[]>;
  remoteSetError: string | null;
  remoteServersError: string | null;
  setRemoteRequests: Record<string, unknown>[];
  remoteSetNetworkDown: boolean;
  remoteServersReads: number;
};
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

test.use({ seed: boardSeed });

const env = (page: Page): RemoteEnv => {
  const dialog = async (name: string) => {
    await page.locator(`[data-testid=session-settings-open][data-name="${name}"]`).click();
    const dlg = page.getByTestId("settings-dialog");
    await expect(dlg.getByTestId("settings-model")).toBeVisible();
    return dlg;
  };
  return {
    page,
    async open(name, init = {}) {
      await page.goto("/");
      await withMock(page, (m, a) => {
        m.remoteAgentServers = a.servers;
        m.remoteSelections[a.name] = a.selections;
        m.remoteSetError = a.setError;
        m.remoteSetNetworkDown = false;
        m.remoteServersReads = 0;
        m.remoteServersError = a.serversError;
        m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", name: a.name });
        m.centerSessionsChanged("changed", a.name);
      }, { name, servers: init.servers === undefined ? structuredClone(REMOTE_SERVERS) : init.servers, selections: init.selections ?? [], setError: init.setError ?? null, serversError: init.serversError ?? null } as never);
      return dialog(name);
    },
    reopen: async (name) => {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
      return dialog(name);
    },
    setServers: (servers) => withMock(page, (m, a) => { m.remoteAgentServers = a; }, servers as never),
    failServers: (reason) => withMock(page, (m, a) => { m.remoteServersError = a; }, reason as never),
    serverReads: () => withMock(page, (m) => m.remoteServersReads),
    failSave: (kind) => withMock(page, (m, k) => { m.remoteSetNetworkDown = k === "network"; m.remoteSetError = k === "center" ? "保存できない" : null; }, kind as never),
    requests: () => withMock(page, (m) => m.setRemoteRequests),
    changed: (name, selections) => withMock(page, (m, a) => { m.remoteSelections[a.name] = a.selections; m.centerSessionsChanged("changed", a.name); }, { name, selections } as never),
  };
};

test.describe("session remote agent (#43)", () => {
  remoteAgentTests((title, fn) => test(title, ({ page }) => fn(env(page))), expect, (name) => `${SHOT_DIR}/${name}.png`);
});
