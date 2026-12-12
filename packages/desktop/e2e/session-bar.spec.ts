import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  centerRemotes: unknown[];
  centerRemotesHold: boolean;
  centerRemotesPending: number;
  centerUnreachableError: string | null;
  calls: { cmd: string; args: Record<string, unknown> }[];
};

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const remote = (id: string, session: string, state: string) => ({ remote_id: id, session, owners: [session], server: `srv-${id}`, state, createdAt: "2026-11-20T00:00:00.000Z" });
const setRemotes = (page: Page, list: unknown[]) => withMock(page, (m, a) => void (m.centerRemotes = a), list);
const remoteReads = (page: Page) => withMock(page, (m) => m.calls.filter((c) => c.cmd === "center_call" && c.args.name === "remote_list").length);
const bar = (page: Page, name: string) => page.locator(`[data-testid="session-bar"][data-session="${name}"]`);
const tip = (page: Page) => page.locator("[data-reka-popper-content-wrapper]");

test("the bar's 'つながらない' mark shows the center's reason in its tooltip", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await expect(bar(page, "careery").getByTestId("session-unreachable")).toHaveCount(0);
  await withMock(page, (m) => void (m.centerUnreachableError = "Connection refused (os error 61)"));
  await page.locator("header h1").click();
  const mark = bar(page, "careery").getByTestId("session-unreachable");
  await expect(mark).toHaveText("つながらない");
  await mark.hover();
  await expect(tip(page)).toContainText("Connection refused (os error 61)");
});

test("the remote button's count follows the running remotes of the session", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  const btn = bar(page, "careery").getByTestId("session-remote-open");
  await expect(btn.getByTestId("session-remote-running")).toHaveCount(0);
  await setRemotes(page, [remote("a", "careery", "running"), remote("b", "careery", "stopped"), remote("c", "stroke-board", "running")]);
  await expect(btn.getByTestId("session-remote-running")).toHaveText("1", { timeout: 5000 });
  await setRemotes(page, [remote("a", "careery", "running"), remote("b", "careery", "running")]);
  await expect(btn.getByTestId("session-remote-running")).toHaveText("2", { timeout: 5000 });
  await setRemotes(page, []);
  await expect(btn.getByTestId("session-remote-running")).toHaveCount(0, { timeout: 5000 });
  await expect(btn).toHaveAttribute("data-running", "0");
});

test("with the remote dialog open, the remote list is still read once per 3 s (bar and dialog share the read)", async ({ page }) => {
  await page.goto("/");
  await pickSession(page, "careery");
  await setRemotes(page, [remote("a", "careery", "running")]);
  await bar(page, "careery").getByTestId("session-remote-open").click();
  await expect(page.getByTestId("session-remote")).toHaveCount(1);
  const before = await remoteReads(page);
  await page.waitForTimeout(6500);
  // one reader: 2 (at most 3) reads in 6.5 s; two readers would make 4 or more
  expect((await remoteReads(page)) - before).toBeLessThanOrEqual(3);
});

test("right after switching sessions the new session's count shows, even while a read for the old one is under way", async ({ page }) => {
  await page.goto("/");
  await setRemotes(page, [remote("a", "careery", "running"), remote("b", "stroke-board", "running"), remote("c", "stroke-board", "running")]);
  await pickSession(page, "careery");
  await expect(bar(page, "careery").getByTestId("session-remote-running")).toHaveText("1", { timeout: 5000 });
  // hold the next read, so it is under way when the session changes
  await withMock(page, (m) => void (m.centerRemotesHold = true));
  await expect.poll(() => withMock(page, (m) => m.centerRemotesPending), { timeout: 5000 }).toBeGreaterThan(0);
  await pickSession(page, "stroke-board");
  await expect(bar(page, "stroke-board").getByTestId("session-remote-running")).toHaveText("2", { timeout: 1000 });
  // the read for the new session (not the old one) decides the count
  await setRemotes(page, [remote("b", "stroke-board", "running"), remote("c", "stroke-board", "running"), remote("d", "stroke-board", "running")]);
  await withMock(page, (m) => void (m.centerRemotesHold = false));
  await expect(bar(page, "stroke-board").getByTestId("session-remote-running")).toHaveText("3", { timeout: 1500 });
});
