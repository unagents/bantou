import { test as base, expect } from "@playwright/test";
import { startStack, type Stack } from "./stack";

export const test = base.extend<{ baseURL: string; freshMutations: void }, { stack: Stack }>({
  stack: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const stack = await startStack();
      await use(stack);
      await stack.close();
    },
    { scope: "worker" },
  ],
  // The stack lives for the worker: the mutations one test sent are not seen by the next (two tests in one worker that
  // both create "gamma" would otherwise see ["gamma", "gamma"]).
  freshMutations: [
    async ({ stack }, use) => {
      stack.mutations.length = 0;
      stack.requestLog.length = 0;
      stack.sessionChangesReads.length = 0;
      // W76: the fake's login (a running attempt of an agent comes back as is on start) and what the relogin tests set
      stack.resetAgentLogin();
      // 0.1.111: with 2 or more agents a new session needs one chosen: a list left by another test is not seen by the next
      stack.setNamedAgents(null);
      stack.center.tools.delete("sessions_unreachable");
      stack.center.tools.delete("sessions_reason"); // the center answers, but could not read some of its records
      stack.center.tools.delete("restart_refusal");
      await use();
    },
    { auto: true },
  ],
  baseURL: async ({ stack }, use) => use(stack.base),
  extraHTTPHeaders: async ({ stack }, use) => use(stack.headers),
});

export { expect };

/** The header's slide has arrived (its position, not a fixed time: under load the 200 ms transition takes longer): the actions / the name face fills the view. */
async function headerArrived(page: import("@playwright/test").Page, face: "actions" | "name"): Promise<void> {
  const off = () =>
    page.evaluate((f) => {
      const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
      const view = box("phone-header-slide");
      const track = box("phone-header-track");
      return Math.abs(track.x + (f === "actions" ? track.width / 2 : 0) - view.x);
    }, face);
  await expect.poll(off).toBeLessThan(0.5);
}

/** Phone header: bring the actions face (settings / sleep / remote) in. A no-op where there is no toggle (PC width) or it is already open. */
export async function openPhoneActions(page: import("@playwright/test").Page): Promise<void> {
  const t = page.getByTestId("phone-header-toggle");
  if ((await t.count()) === 0 || (await t.getAttribute("aria-expanded")) === "true") return;
  await t.click();
  await expect(t).toHaveAttribute("aria-expanded", "true");
  await headerArrived(page, "actions");
}
/** The inverse: back to the name face. */
export async function openPhoneName(page: import("@playwright/test").Page): Promise<void> {
  const t = page.getByTestId("phone-header-toggle");
  if ((await t.count()) === 0 || (await t.getAttribute("aria-expanded")) !== "true") return;
  await t.click();
  await expect(t).toHaveAttribute("aria-expanded", "false");
  await headerArrived(page, "name");
}
