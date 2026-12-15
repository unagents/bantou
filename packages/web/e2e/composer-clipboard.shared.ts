import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const MOD = "ControlOrMeta";

/** Put `items` (mime -> text; "image/png" -> base64) on the real clipboard. */
async function setClipboard(page: Page, items: Record<string, string>) {
  await page.evaluate(async (it) => {
    const parts: Record<string, Blob> = {};
    for (const [t, v] of Object.entries(it)) {
      parts[t] = t === "image/png" ? new Blob([Uint8Array.from(atob(v), (c) => c.charCodeAt(0))], { type: t }) : new Blob([v], { type: t });
    }
    await navigator.clipboard.write([new ClipboardItem(parts)]);
  }, items);
}

/** The composer's textarea, with a note of every paste / beforeinput event that reached the window and whether it was cancelled. */
async function open(page: Page, stack: Parameters<typeof putConversationSession>[0], url: string, ready: string) {
  putConversationSession(stack);
  await page.goto(url);
  await expect(page.getByTestId(ready)).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __ev: string[] };
    w.__ev = [];
    for (const t of ["paste", "beforeinput", "copy", "cut"]) {
      window.addEventListener(t, (e) => w.__ev.push(`${t}:${(e as InputEvent).inputType ?? ""}:${e.defaultPrevented}`), { capture: false });
    }
  });
  const input = page.getByTestId("conversation-session").getByTestId("composer-input");
  await expect(input).toBeVisible();
  await input.click();
  return input;
}

export function clipboardTests(url: string, ready: string) {
  test.beforeEach(async ({ context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  });

  test("Ctrl/Cmd+V pastes multi-line and long text", async ({ page, stack }) => {
    const input = await open(page, stack, url, ready);
    const long = "あ".repeat(3000);
    await setClipboard(page, { "text/plain": `1行目\n2行目\n${long}` });
    await page.keyboard.press(`${MOD}+V`);
    await expect(input).toHaveValue(`1行目\n2行目\n${long}`);
    const ev = await page.evaluate(() => (window as unknown as { __ev: string[] }).__ev);
    expect(ev.some((e) => e.startsWith("paste:") && e.endsWith(":false"))).toBe(true);
    expect(ev.filter((e) => e.startsWith("beforeinput:insertFromPaste")).every((e) => e.endsWith(":false"))).toBe(true);
  });

  test("a spreadsheet copy (text + html + image) pastes the text and attaches no image", async ({ page, stack }) => {
    const input = await open(page, stack, url, ready);
    await setClipboard(page, { "text/plain": "a\tb\n1\t2", "text/html": "<table><tr><td>a</td><td>b</td></tr></table>", "image/png": png });
    await page.keyboard.press(`${MOD}+V`);
    await expect(input).toHaveValue("a\tb\n1\t2");
    await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
  });

  test("an image-only paste still attaches the image", async ({ page, stack }) => {
    await open(page, stack, url, ready);
    const upload = page.waitForRequest((r) => r.url().includes("/attachments") && r.method() === "POST");
    await setClipboard(page, { "image/png": png });
    await page.keyboard.press(`${MOD}+V`);
    await upload;
  });

  test("select-all, copy, cut and undo work in the input", async ({ page, stack }) => {
    const input = await open(page, stack, url, ready);
    await input.fill("hello world");
    await page.keyboard.press(`${MOD}+A`);
    await page.keyboard.press(`${MOD}+C`);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("hello world");
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await page.keyboard.press(`${MOD}+A`);
    await page.keyboard.press(`${MOD}+X`);
    await expect(input).toHaveValue("");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("hello world!");
    await page.keyboard.press(`${MOD}+Z`);
    await expect(input).toHaveValue("hello world!");
    const ev = await page.evaluate(() => (window as unknown as { __ev: string[] }).__ev);
    expect(ev.filter((e) => /^(copy|cut):/.test(e)).every((e) => e.endsWith(":false"))).toBe(true);
  });

  test("the input is editable, selectable text (no readonly, user-select, or captured keys)", async ({ page, stack }) => {
    const input = await open(page, stack, url, ready);
    const st = await input.evaluate((el: HTMLTextAreaElement) => ({ ro: el.readOnly, dis: el.disabled, us: getComputedStyle(el).userSelect, pe: getComputedStyle(el).pointerEvents }));
    expect(st.ro).toBe(false);
    expect(st.dis).toBe(false);
    expect(st.us).not.toBe("none");
    expect(st.pe).not.toBe("none");
  });

  test("text of a message can be selected and copied", async ({ page, stack }) => {
    await open(page, stack, url, ready);
    const msg = page.getByTestId("conversation-session").getByTestId("message-assistant").filter({ hasText: "最初の応答" });
    await expect(msg).toBeVisible();
    await msg.getByText("最初の応答").click({ clickCount: 3 });
    const sel = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(sel).toContain("最初の応答");
    await page.keyboard.press(`${MOD}+C`);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("最初の応答");
  });

  void CONV;
}
