import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  inputs: { session: string; data: string }[];
  attachCalls: unknown[];
  pickFiles: string[];
  refusedInputs: string[];
  sessionDocs: { op: string; withLock: boolean }[];
  centerWithoutInputLock: boolean;
  outputStarts: { session: string }[];
  sessionOutput: (session: string, id: number, text: string) => void;
  centerInputLock: (name: string, locked: boolean, notify?: boolean) => void;
  centerAuth: (name: string, auth: string, loginError?: string | null) => void;
};

const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;

const typed = (page: Page) => mock(page, (m) => m.inputs.map((i) => atob(i.data)).join("|"));
const SESSION = "agent-messenger";
const lock = (page: Page, locked: boolean, notify = true) =>
  page.evaluate(([l, n]) => (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.centerInputLock("agent-messenger", l as boolean, n as boolean), [locked, notify]);
const band = (page: Page) => page.getByTestId("terminal-lock");
const ready = async (page: Page) => {
  await page.goto("/");
  await expect.poll(() => mock(page, (m) => m.outputStarts.at(-1)?.session)).toBe(SESSION);
  await page.getByTestId("terminal").click();
};
const settle = (page: Page) => page.waitForTimeout(400);
const paste = (page: Page, items: { text?: string; file?: { name: string; type: string; bytes: number[] } }) =>
  page.evaluate((it) => {
    const dt = new DataTransfer();
    if (it.text) dt.setData("text/plain", it.text);
    if (it.file) dt.items.add(new File([new Uint8Array(it.file.bytes)], it.file.name, { type: it.file.type }));
    document.querySelector(".xterm-helper-textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, items);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];

test("held input: the band shows, nothing typed goes out, and nothing is kept for later", async ({ page }) => {
  await ready(page);
  await expect(band(page)).toHaveCount(0);
  await lock(page, true);
  await expect(band(page)).toContainText("center が指示を送っています。エージェントが動き始めると入力できます");
  await page.keyboard.type("held-text");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("ArrowUp");
  await paste(page, { text: "pasted-text" });
  await paste(page, { file: { name: "image.png", type: "image/png", bytes: PNG } });
  await settle(page);
  expect(await typed(page)).toBe("");
  expect(await mock(page, (m) => m.attachCalls.length)).toBe(0);
  // the attach button is off
  await expect(page.getByTestId("terminal-attach")).toBeDisabled();
  // lifted: the band goes and typing works at once; what was typed while held does not come back
  await lock(page, false);
  await expect(band(page)).toHaveCount(0);
  await page.keyboard.type("after");
  // the screen may send "after" as more than one input message (typed() joins them with "|"): what matters is that every character arrived, in order
  const joined = async () => (await typed(page)).replaceAll("|", "");
  await expect.poll(joined).toBe("after");
  await settle(page);
  expect(await joined()).toBe("after");
  expect(await mock(page, (m) => m.refusedInputs.length)).toBe(0);
  // output and selection of the terminal are untouched while held: output still shows
  await lock(page, true);
  await mock(page, (m) => m.sessionOutput("agent-messenger", 900, "still-shown\r\n"));
  await expect(page.locator('[data-testid="terminal"] .xterm-rows')).toContainText("still-shown");
});

test("held input: dropped and picked files are not sent", async ({ page }) => {
  await ready(page);
  await lock(page, true);
  await expect(band(page)).toBeVisible();
  const box = (await page.getByTestId("terminal-pane").boundingBox())!;
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  await page.evaluate(
    ([x, y]) => (window as unknown as { __BANTOU_MOCK__: Mock & { fileDrop: (p: string[], x: number, y: number) => void } }).__BANTOU_MOCK__.fileDrop(["/Users/me/a.png"], x as number, y as number),
    [(box.x + box.width / 2) * dpr, (box.y + box.height / 2) * dpr],
  );
  await settle(page);
  expect(await mock(page, (m) => m.attachCalls.length)).toBe(0);
  expect(await typed(page)).toBe("");
});

test("held input: the terminal's auto-reply still goes (and only that)", async ({ page }) => {
  await ready(page);
  await lock(page, true);
  await expect(band(page)).toBeVisible();
  // a device-attributes query in the output: xterm answers it through its input
  await mock(page, (m) => m.sessionOutput("agent-messenger", 901, "\x1b[c"));
  await expect.poll(() => typed(page)).toMatch(/^\x1b\[\?[0-9;]*c$/);
  await page.keyboard.type("nope");
  await settle(page);
  expect(await typed(page)).toMatch(/^\x1b\[\?[0-9;]*c$/);
  expect(await mock(page, (m) => m.refusedInputs.length)).toBe(0);
});

test("the login need comes first: its button shows, the lock band does not, input stays held", async ({ page }) => {
  await ready(page);
  await lock(page, true);
  await expect(band(page)).toBeVisible();
  await mock(page, (m) => m.centerAuth("agent-messenger", "login_required"));
  await expect(page.getByTestId("terminal-auth")).toBeVisible();
  await expect(band(page)).toHaveCount(0);
  await page.keyboard.type("x");
  await settle(page);
  expect(await typed(page)).toBe("");
  await mock(page, (m) => m.centerAuth("agent-messenger", "ok"));
  await expect(band(page)).toBeVisible();
});

test("typed before the lock reached the screen: the center's refusal is the band, not a red error, and it goes when lifted", async ({ page }) => {
  await ready(page);
  await lock(page, true, false); // the center holds it; the screen is not told
  await page.keyboard.type("early");
  await expect(band(page)).toBeVisible();
  await expect(page.getByTestId("terminal-error")).toHaveCount(0);
  expect(await mock(page, (m) => m.refusedInputs.length)).toBeGreaterThan(0);
  await lock(page, false, false);
  await mock(page, (m) => m.centerInputLock("agent-messenger", false)); // the change event: lock prop false -> shown state reset by a read
  await page.keyboard.type("ok");
  await expect(band(page)).toHaveCount(0);
  await expect.poll(() => typed(page)).toContain("ok");
});

test("an older center (no inputLocked): the list and the terminal work; asked again once, then without the field", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => mock(page, (m) => m.outputStarts.at(-1)?.session)).toBe(SESSION);
  await mock(page, (m) => void (m.centerWithoutInputLock = true));
  await pickSession(page, "careery");
  await mock(page, (m) => void m.sessionDocs.splice(0));
  // two more reads of the list (every pointer press reads it)
  await page.getByTestId("terminal").click();
  await settle(page);
  await page.getByTestId("terminal").click();
  await settle(page);
  const docs = await mock(page, (m) => m.sessionDocs.filter((d) => d.op === "Sessions"));
  // the first read after the center changed is refused once (with the field); from then on none is sent with it
  expect(docs.filter((d) => d.withLock).length).toBeLessThanOrEqual(1);
  expect(docs.filter((d) => !d.withLock).length).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId("side-row").first()).toBeVisible();
  await page.keyboard.type("ok");
  await expect.poll(() => typed(page)).toContain("ok");
  await expect(band(page)).toHaveCount(0);
});

test("screenshot: held input", async ({ page }) => {
  await ready(page);
  await mock(page, (m) => m.sessionOutput("agent-messenger", 910, "claude is starting…\r\n"));
  await lock(page, true);
  await expect(band(page)).toBeVisible();
  await page.screenshot({ path: resolve(import.meta.dirname, "../../../reports/input-locked.png") });
});
