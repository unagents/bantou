import type { Page } from "@playwright/test";
import { remoteAgentTests, REMOTE_SERVERS, type RemoteEnv } from "../../ui/e2e/session-remote-agent.shared";
import { test, expect, openPhoneActions } from "./fixtures";
import type { Stack } from "./stack";

// #43: the remote agent of a session's settings. The expectations are the desktop's too (packages/ui/e2e/session-remote-agent.shared.ts); this is the fake center's side.
export function remoteAgentWebTests() {
  test.afterEach(({ stack }) => void Object.assign(stack.remote, { servers: null, selections: {}, setError: null, serversError: null, setRequests: [], serversReads: 0 }));
  const env = (page: Page, stack: Stack): RemoteEnv => {
    const dialog = async (name: string) => {
      const phone = (page.viewportSize()?.width ?? 1280) < 1024;
      await page.goto(phone ? `/s/${name}` : "/");
      if (phone) await openPhoneActions(page);
      await (phone ? page.getByTestId("session-settings-open").first() : page.locator(`[data-testid="session-settings-open"][data-name="${name}"]`)).click();
      const dlg = page.getByTestId("settings-dialog");
      await expect(dlg.getByTestId("settings-model")).toBeVisible();
      return dlg;
    };
    return {
      page,
      async open(name, init = {}) {
        stack.center.tools.set("session_list", [{ name, state: "connected" }]);
        stack.remote.servers = init.servers === undefined ? structuredClone(REMOTE_SERVERS) : init.servers;
        stack.remote.selections = init.selections ? { [name]: structuredClone(init.selections) } : {};
        stack.remote.setError = init.setError ?? null;
        stack.remote.serversError = init.serversError ?? null;
        stack.remote.setRequests = [];
        stack.remote.serversReads = 0;
        return dialog(name);
      },
      reopen: async (name) => {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
        return dialog(name);
      },
      setServers: async (servers) => void (stack.remote.servers = servers),
      failServers: async (reason) => void (stack.remote.serversError = reason),
      serverReads: async () => stack.remote.serversReads,
      failSave: async (kind) => {
        stack.remote.setError = kind === "center" ? "保存できない" : null;
        await page.unroute("**/graphql**");
        if (kind === "network") await page.route("**/graphql**", (r) => (r.request().postData()?.includes("setRemoteAgent(") ? r.abort("connectionfailed") : r.fallback()));
      },
      requests: async () => stack.remote.setRequests,
      changed: async (name, selections) => {
        stack.remote.selections[name] = structuredClone(selections);
        await stack.pushSessionsEvent("changed", name);
      },
    };
  };
  remoteAgentTests((title, fn) => test(title, ({ page, stack }) => fn(env(page, stack))), expect, (name) => `test-results/${name}-${test.info().project.name}.png`);
}
