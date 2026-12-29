import { readFileSync } from "node:fs";
import path from "node:path";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { Seed } from "./mock/bantou";
import { E2E_DIR } from "./paths";
import { boardSeed } from "./seed";

// #254: the add-agent wizard's auth App while the Panel's own list of the internal target is still being fetched.
// The center is the mock, the list answered late (mcpAppDelayMs). The save in that window must still open the App.

const ROOT = path.resolve(E2E_DIR, "../..");
const contract = JSON.parse(readFileSync(path.join(ROOT, "center/test/fixtures/mcp-apps/contract.json"), "utf8"));
const PROXY_HTML = readFileSync(path.join(ROOT, "ui/mcp-app/sandbox-proxy.html"), "utf8");
const SANDBOX_URL = "http://mcp-app-sandbox.test/proxy.html";
const AGENT = "needs-login";
const TARGET = `__kuroco_auth__:${encodeURIComponent(AGENT)}`;

const mcpApps: NonNullable<Seed["mcpApps"]> = {
  sandboxUrl: SANDBOX_URL,
  tools: { [TARGET]: contract.tools.ok },
  open: { show_counter: contract.open.ok },
  call: { show_counter: contract.call.userShowCounter.response },
};

type M = {
  center: { enabled: boolean };
  agentsV2: boolean;
  namedAgents: Record<string, unknown>[] | null;
  kurocoRegistered: { agentName: string; models: { id: string; label: string }[]; defaultModelId: string | null }[] | null;
  kurocoAuthStates: Record<string, string>;
  mcpAppDelayMs: Record<string, number>;
  mcpAppOps: { op: string; variables: Record<string, unknown> }[];
};
const mock = <T>(page: Page, fn: (m: M) => T) =>
  page.evaluate((src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__), fn.toString()) as Promise<T>;
const listOps = async (page: Page) => (await mock(page, (m) => m.mcpAppOps)).map((o) => o.op).filter((o) => o === "McpAppTools");

/** The wizard on its name step, the picked agent needing its auth, the list of the internal target answered 2.5 s late. */
async function toNameStep(page: Page): Promise<Locator> {
  await page.route("http://mcp-app-sandbox.test/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: {
        "content-security-policy": new URL(route.request().url()).searchParams.get("csp") ?? "default-src 'none'",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
      body: PROXY_HTML,
    }),
  );
  await page.goto("/");
  await mock(page, (m) => {
    const base = { path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
    m.center.enabled = true;
    m.agentsV2 = true;
    m.namedAgents = [{ ...base, id: "claude", name: "claude", kind: "claude", version: "2.0.0", loginHome: "TERMINAL" }];
    m.kurocoRegistered = [{ agentName: "needs-login", models: [{ id: "m1", label: "model-one" }], defaultModelId: "m1" }];
    m.kurocoAuthStates = { "needs-login": "UNCONFIGURED" };
    m.mcpAppDelayMs = { McpAppTools: 2500 };
  });
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true }).click();
  await page.getByTestId("named-agents").getByTestId("named-agent-add").click();
  const wiz = page.getByTestId("add-agent-wizard");
  await expect(wiz).toBeVisible();
  await wiz.getByTestId("wizard-kuroco-needs-login").click();
  await wiz.getByTestId("wizard-next").click();
  await expect(wiz.getByTestId("wizard-kuroco-auth")).toHaveAttribute("data-tone", "needed");
  return wiz;
}

test.use({ seed: { ...boardSeed, mcpApps } });

test("the save alone: the auth App is opened from the late list", async ({ page }) => {
  const wiz = await toNameStep(page);
  await wiz.getByTestId("wizard-save").click();
  await expect(wiz.locator('[data-testid="wizard-kuroco-mcp-app-frame"]')).toBeVisible();
  await expect(wiz.getByTestId("wizard-error")).toHaveCount(0);
  expect(await listOps(page)).toEqual(["McpAppTools"]);
});

test("the save while the Panel's own list is still being fetched: the auth App is opened, not ended as a failure", async ({ page }) => {
  const wiz = await toNameStep(page);
  // The hand-pressed list first (answered 2.5 s later), then the save inside that window.
  await wiz.locator('[data-testid="wizard-kuroco-mcp-app-list"]').click();
  await wiz.getByTestId("wizard-save").click();

  await expect(wiz.locator('[data-testid="wizard-kuroco-mcp-app-frame"]')).toBeVisible();
  await expect(wiz.getByTestId("wizard-error")).toHaveCount(0);
  // One list was enough: the automatic open waited for the one already on its way.
  expect(await listOps(page)).toEqual(["McpAppTools"]);
});
