import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, pickSession, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  centerRemotes: unknown[];
  outputStarts: { session: string; after: number | null }[];
  outputStops: string[];
  inputs: { session: string; data: string }[];
  resizes: { session: string; cols: number; rows: number }[];
  sessionOutput: (session: string, id: number, text: string) => void;
  sessionReset: (session: string) => void;
  sessionOutputStatus: (session: string, state: string) => void;
};

const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;

/** The stream of `session` has been started (the view is attached and listening). */
const streaming = (page: Page, session: string) =>
  expect.poll(() => mock(page, (m) => m.outputStarts.at(-1)?.session)).toBe(session);

const send = async (page: Page, session: string, id: number, text: string) => {
  await streaming(page, session);
  await page.evaluate(
    ([s, i, t]) =>
      (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.sessionOutput(s as string, i as number, t as string),
    [session, id, text],
  );
};

const reset = async (page: Page, session: string) => {
  await streaming(page, session);
  await page.evaluate((s) => (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.sessionReset(s), session);
};

const term = (page: Page) => page.getByTestId("terminal");
const decodeInputs = (page: Page) =>
  mock(page, (m) => m.inputs.map((i) => atob(i.data)).join(""));

test("two columns: side menu | terminal; the bar's remote button opens the session's remotes", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => {
    m.centerRemotes = [
      {
        remote_id: "c-0123456789-careery",
        session: "careery",
        owners: ["careery"],
        server: "bantou-server",
        state: "running",
        model: "opus",
        createdAt: "2026-10-29T00:59:50.000Z",
      },
      { remote_id: "c-0123456789-stroke-board", session: "stroke-board", owners: [], server: "other-server", state: "stopped", createdAt: "2026-10-29T00:00:00.000Z" },
      // a second server of careery: its cap is its own row (one row per server)
      { remote_id: "c-0123456789-careery", session: "careery", owners: [], server: "third-server", state: "stopped", createdAt: "2026-10-29T00:00:00.000Z" },
      // the old shared cap (no session) is never shown in a session's list
      { remote_id: "c-0123456789", owners: [], server: "shared-old-server", state: "stopped", createdAt: "2026-10-28T00:00:00.000Z" },
    ];
  });
  await pickSession(page, "careery");

  // no middle column any more
  await expect(page.getByTestId("middle-col")).toHaveCount(0);
  await expect(page.getByTestId("session-remote")).toHaveCount(0);

  // the bar above the terminal: the session's name, and the remote button with the running count
  const bar = page.getByTestId("session-bar");
  await expect(bar.getByTestId("session-bar-name")).toHaveText("careery");
  const remoteBtn = bar.getByTestId("session-remote-open");
  await expect(remoteBtn.getByTestId("session-remote-running")).toHaveText("1");

  // the remote button opens the dialog: only the selected session's remotes
  await remoteBtn.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("session-remote")).toHaveCount(2);
  await expect(dialog.getByTestId("session-remote").nth(0)).toContainText("bantou-server");
  await expect(dialog.getByTestId("session-remote").nth(1)).toContainText("third-server");
  // a row is the cap's id, server, model and state (the schema's `remotes` has no worker / task lines)
  await expect(dialog.getByTestId("session-remote").nth(0).getByTestId("session-remote-state")).toHaveText("running");
  await expect(dialog.getByTestId("session-remote").nth(0).getByTestId("session-remote-model")).toHaveText("opus");
  await expect(dialog.getByTestId("session-remote").nth(1).getByTestId("session-remote-state")).toHaveText("stopped");
  await expect(dialog).not.toContainText("other-server");
  await expect(dialog).not.toContainText("shared-old-server");
  // Esc closes it
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("session-remote")).toHaveCount(0);

  // another session: its own remotes; nothing running, no count
  await pickSession(page, "stroke-board");
  await expect(remoteBtn.getByTestId("session-remote-running")).toHaveCount(0);
  await remoteBtn.click();
  await expect(dialog.getByTestId("session-remote")).toHaveCount(1);
  await expect(dialog.getByTestId("session-remote")).toContainText("other-server");
  // the close button closes it
  await dialog.getByRole("button", { name: /close|閉じる/i }).click();
  await expect(page.getByTestId("session-remote")).toHaveCount(0);
  // a session without a cap: no rows
  await pickSession(page, "agent-messenger");
  await remoteBtn.click();
  await expect(dialog.getByTestId("session-remotes-none")).toBeVisible();
  await expect(dialog.getByTestId("session-remote")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await pickSession(page, "careery");

  // right: the terminal with the output of the session
  await send(page, "careery", 1, "claude --remote-control careery\r\n$ ");
  await expect(term(page)).toContainText("claude --remote-control careery");

  // order of the columns: side menu < terminal; the bar is above the terminal
  const side = await page.getByRole("navigation", { name: "セッション一覧" }).boundingBox();
  const barBox = await bar.boundingBox();
  const right = await page.getByTestId("terminal-pane").boundingBox();
  expect(right!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 2);
  expect(barBox!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 2);
  expect(right!.y).toBeGreaterThanOrEqual(barBox!.y + barBox!.height - 2);

  // no "add task instruction" button any more
  await expect(page.getByRole("button", { name: /タスク追加を指示/ })).toHaveCount(0);
  await page.screenshot({ path: resolve(SHOT_DIR, "two-columns.png"), fullPage: true });
});

test("the output stream is started for the selected session and resumes after the held chunk id", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => mock(page, (m) => m.outputStarts)).toEqual([{ session: "agent-messenger", after: null }]);
  await send(page, "agent-messenger", 1, "first\r\n");
  await send(page, "agent-messenger", 2, "second\r\n");
  await expect(term(page)).toContainText("second");

  await pickSession(page, "careery");
  await expect(term(page)).not.toContainText("second");
  expect(await mock(page, (m) => m.outputStops)).toEqual(["agent-messenger"]);
  await send(page, "careery", 1, "careery output\r\n");
  await expect(term(page)).toContainText("careery output");

  // back: the buffer is repainted and the stream resumes after id 2
  await pickSession(page, "agent-messenger");
  await expect(term(page)).toContainText("second");
  await expect(term(page)).not.toContainText("careery output");
  const starts = await mock(page, (m) => m.outputStarts);
  expect(starts.at(-1)).toEqual({ session: "agent-messenger", after: 2 });
});

test("a repeated chunk id is not written twice", async ({ page }) => {
  await page.goto("/");
  await send(page, "agent-messenger", 1, "dup-line\r\n");
  await send(page, "agent-messenger", 1, "dup-line\r\n");
  await send(page, "agent-messenger", 2, "end\r\n");
  await expect(term(page)).toContainText("end");
  const text = await term(page).innerText();
  expect(text.split("dup-line").length - 1).toBe(1);
});

test("reset clears the terminal and repaints from what follows (also the held id)", async ({ page }) => {
  await page.goto("/");
  await send(page, "agent-messenger", 5, "old screen\r\n");
  await expect(term(page)).toContainText("old screen");
  await reset(page, "agent-messenger");
  await expect(term(page)).not.toContainText("old screen");
  // after a reset ids start over: id 1 is accepted again
  await send(page, "agent-messenger", 1, "new screen\r\n");
  await expect(term(page)).toContainText("new screen");
  // leaving and coming back resumes after 1, and the old screen is gone
  await pickSession(page, "careery");
  await pickSession(page, "agent-messenger");
  await expect(term(page)).toContainText("new screen");
  await expect(term(page)).not.toContainText("old screen");
  expect((await mock(page, (m) => m.outputStarts)).at(-1)).toEqual({ session: "agent-messenger", after: 1 });
});

test("keystrokes go to session_input as base64 for the shown session", async ({ page }) => {
  await page.goto("/");
  await send(page, "agent-messenger", 1, "$ ");
  await expect(term(page)).toContainText("$");
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("ls -l");
  await page.keyboard.press("Enter");
  await expect.poll(() => decodeInputs(page)).toBe("ls -l\r");
  expect((await mock(page, (m) => m.inputs)).every((i) => i.session === "agent-messenger")).toBe(true);

  await pickSession(page, "careery");
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("x");
  await expect.poll(() => mock(page, (m) => m.inputs.at(-1))).toEqual({ session: "careery", data: "eA==" });
});

test("shift+enter is sent once as ESC CR; plain Enter and ctrl+enter stay as xterm sends them", async ({ page }) => {
  await page.goto("/");
  await send(page, "agent-messenger", 1, "$ ");
  await expect(term(page)).toContainText("$");
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("a");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("b");
  await page.keyboard.press("Enter");
  await expect.poll(() => decodeInputs(page)).toBe("a\x1b\rb\r");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.type("c");
  await expect.poll(() => decodeInputs(page)).toBe("a\x1b\rb\r\rc");
});

test("fit and window resize go to session_resize", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => mock(page, (m) => m.resizes.length)).toBeGreaterThan(0);
  const first = (await mock(page, (m) => m.resizes)).at(-1)!;
  expect(first.session).toBe("agent-messenger");
  expect(first.cols).toBeGreaterThan(10);
  expect(first.rows).toBeGreaterThan(5);

  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect.poll(() => mock(page, (m) => m.resizes.at(-1)!.cols)).toBeGreaterThan(first.cols);
  const last = (await mock(page, (m) => m.resizes)).at(-1)!;
  expect(last.rows).toBeGreaterThan(first.rows);
});

test("the stream state is shown: reconnecting", async ({ page }) => {
  await page.goto("/");
  // Rust emits the state only after the view is listening (the stream starts after `listen`): wait for that.
  await streaming(page, "agent-messenger");
  await expect(page.getByTestId("terminal-retrying")).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.sessionOutputStatus("agent-messenger", "retrying"),
  );
  await expect(page.getByTestId("terminal-retrying")).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.sessionOutputStatus("agent-messenger", "connected"),
  );
  await expect(page.getByTestId("terminal-retrying")).toHaveCount(0);
  await expect(sideRow(page, "agent-messenger")).toBeVisible();
});

test("the terminal pane does not keep growing and resize is not sent repeatedly", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => mock(page, (m) => m.resizes.length)).toBeGreaterThan(0);
  // let any fit -> grow -> ResizeObserver feedback loop run
  await page.waitForTimeout(1500);
  const count = await mock(page, (m) => m.resizes.length);
  const paneBefore = (await page.getByTestId("terminal-pane").boundingBox())!;
  await page.waitForTimeout(1500);
  const paneAfter = (await page.getByTestId("terminal-pane").boundingBox())!;

  // height is fixed by the screen, not by the content
  expect(paneAfter.height).toBe(paneBefore.height);
  expect(paneAfter.height).toBeLessThanOrEqual(800);
  expect((await page.getByTestId("right-col").boundingBox())!.height).toBeLessThanOrEqual(800);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800);

  // no more sends while idle; sizes valid, small and never the same twice in a row
  expect(await mock(page, (m) => m.resizes.length)).toBe(count);
  const resizes = await mock(page, (m) => m.resizes);
  expect(resizes.length).toBeLessThan(10);
  for (const r of resizes) {
    expect(Number.isInteger(r.cols) && r.cols >= 1 && r.cols <= 1000).toBe(true);
    expect(Number.isInteger(r.rows) && r.rows >= 1 && r.rows <= 1000).toBe(true);
    expect(r.rows).toBeLessThan(100);
  }
  resizes.slice(1).forEach((r, i) => expect(r).not.toEqual(resizes[i]));
});
