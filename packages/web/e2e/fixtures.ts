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
      stack.center.tools.delete("sessions_unreachable");
      stack.center.tools.delete("restart_refusal");
      await use();
    },
    { auto: true },
  ],
  baseURL: async ({ stack }, use) => use(stack.base),
  extraHTTPHeaders: async ({ stack }, use) => use(stack.headers),
});

export { expect };
