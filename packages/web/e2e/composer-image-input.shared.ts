// (shared by composer-image-input.spec.ts at 390px and pc-composer-image-input.spec.ts at 1440px)
// An attached image is part of what is said, like the text: a small photo inside the frame above the text, counted as content,
// uploaded with progress / failure shown, sent together with the text as one message.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONV, putConversationSession, submit } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const FILE = { name: "p.png", mimeType: "image/png", buffer: png };
const OTHER = "beta";

interface Up {
  /** hold the upload responses until release() */
  hold: boolean;
  /** answer the next uploads with a failure */
  fail: boolean;
  count: number;
  release: () => void;
}

async function setup(page: Page, stack: Parameters<typeof putConversationSession>[0]) {
  putConversationSession(stack);
  stack.conversations[OTHER] = [];
  stack.center.tools.set("session_list", [
    { name: CONV, state: "connected", view: "conversation" },
    { name: OTHER, state: "connected", view: "conversation" },
  ]);
  const up: Up = { hold: false, fail: false, count: 0, release: () => {} };
  let waiters: (() => void)[] = [];
  up.release = () => {
    up.hold = false;
    waiters.forEach((w) => w());
    waiters = [];
  };
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.route("**/api/sessions/*/attachments", async (r) => {
    const n = ++up.count;
    if (up.hold) await new Promise<void>((res) => waiters.push(res));
    if (up.fail) return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "保存できなかった（e2e）" }) });
    await r.fulfill({ json: { saved: [`/saved/up${n}.png`], errors: [], attached: [{ id: `up${n}.png`, name: "p.png" }] } });
  });
  // An image over 192KiB goes in parts (begin → parts/<n>; the last part answers like the single route). Answered in the real shapes.
  const begun = new Map<string, { count: number; got: Set<number> }>();
  await page.route("**/api/sessions/*/attachments/uploads", async (r) => {
    const { size, partSize } = r.request().postDataJSON() as { size: number; partSize: number };
    const id = `u${begun.size + 1}`;
    begun.set(id, { count: Math.ceil(size / partSize), got: new Set() });
    await r.fulfill({ json: { id, partSize, count: begun.get(id)!.count } });
  });
  await page.route("**/api/sessions/*/attachments/uploads/*/parts/*", async (r) => {
    const [, id, index] = /uploads\/([^/]+)\/parts\/(\d+)$/.exec(new URL(r.request().url()).pathname)!;
    const u = begun.get(id!)!;
    u.got.add(Number(index));
    if (u.got.size < u.count) return r.fulfill({ json: { received: u.got.size, count: u.count } });
    const n = ++up.count;
    await r.fulfill({ json: { saved: [`/saved/up${n}.png`], errors: [], attached: [{ id: `up${n}.png`, name: "p.png" }] } });
  });
  // a saved image is read back (GET only; the POSTs above are not images)
  await page.route("**/api/sessions/*/attachments/*", (r) => (r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "image/png", body: png }) : r.fallback()));
  await page.goto(`/s/${CONV}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  return up;
}
const pick = async (page: Page, ...files: (typeof FILE)[]) => {
  await page.getByTestId("composer-attach").click();
  await page.getByTestId("attach-file-input").setInputFiles(files);
};
const isWeb = (page: Page) => page.getByTestId("composer-send").count().then((n) => n > 0);
const sendReqs = (stack: Parameters<typeof putConversationSession>[0]) => stack.sendMessageRequests.map((r, i) => ({ text: r.text, ids: stack.sendMessageAttachments[i] }));
async function go(page: Page, name: string) {
  const back = page.getByTestId("web-back");
  if (await back.first().isVisible().catch(() => false)) await back.first().click();
  const row = page.locator(`[data-testid="side-row"][data-name="${name}"]`);
  const link = row.getByTestId("side-link");
  await ((await link.count()) > 0 ? link : row).click();
  await expect(page).toHaveURL(new RegExp(`/s/${name}$`));
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

export function imageInputTests(vp: { width: number; height: number }) {
  test.describe(`composer image input ${vp.width}px`, () => {
    test.use({ viewport: vp });

    test("1: the image is a small photo inside the frame above the text, with × and a larger view", async ({ page, stack }) => {
      await setup(page, stack);
      await pick(page, FILE);
      const att = page.getByTestId("composer-attachment");
      await expect(att).toHaveCount(1);
      const field = await page.getByTestId("composer-field").boundingBox();
      const photo = page.getByTestId("composer-attachment-image");
      const b = (await photo.boundingBox())!;
      expect(b.width).toBeGreaterThanOrEqual(44);
      expect(b.width).toBeLessThanOrEqual(72);
      expect(Math.abs(b.width - b.height)).toBeLessThan(1);
      const t = (await page.getByTestId("composer-input").boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(t.y + 1);
      expect(b.y).toBeGreaterThanOrEqual(field!.y);
      await expect.poll(() => photo.locator("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0 && i.src.startsWith("blob:"))).toBe(true);
      const x = page.getByTestId("composer-attachment-remove");
      await expect(x).toHaveAttribute("aria-label", "画像を外す");
      const xb = (await x.boundingBox())!;
      expect(xb.width).toBeGreaterThanOrEqual(32);
      expect(xb.height).toBeGreaterThanOrEqual(32);
      await photo.click();
      await expect(page.getByTestId("composer-image-big")).toBeVisible();
      await page.getByTestId("composer-image-big").click();
      await expect(page.getByTestId("composer-image-big")).toHaveCount(0);
      await x.click();
      await expect(att).toHaveCount(0);
    });

    test("2: an image alone is content (also with blank text); nothing at all cannot be sent", async ({ page, stack }) => {
      await setup(page, stack);
      if (await isWeb(page)) await expect(page.getByTestId("composer-send")).toBeDisabled();
      else {
        await page.getByTestId("composer-input").press("Enter");
        await page.waitForTimeout(200);
        expect(stack.sendMessageRequests).toEqual([]);
      }
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      if (await isWeb(page)) {
        await expect(page.getByTestId("composer-field")).toHaveAttribute("data-expanded", "");
        await expect(page.getByTestId("composer-send")).toBeEnabled();
      }
      await page.getByTestId("composer-input").fill("   ");
      await submit(page);
      await expect.poll(() => sendReqs(stack)).toEqual([{ text: "", ids: ["up1.png"] }]);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      // 5: the bubble shows the photo
      await expect(page.getByTestId("message-user-image")).toHaveCount(1);
    });

    test("3: pressing send during an upload waits, then sends text + image once; pressing again takes it back", async ({ page, stack }) => {
      const up = await setup(page, stack);
      up.hold = true;
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment-progress")).toBeVisible();
      await page.getByTestId("composer-input").fill("文");
      await submit(page);
      await expect(page.getByTestId("composer-notice")).toHaveText("画像を送っています");
      await page.waitForTimeout(200);
      expect(stack.sendMessageRequests).toEqual([]);
      // take it back
      await submit(page);
      await expect(page.getByTestId("composer-notice")).toHaveCount(0);
      up.release();
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      await page.waitForTimeout(300);
      expect(stack.sendMessageRequests).toEqual([]);
      // now wait for real
      up.hold = true;
      await pick(page, FILE);
      await submit(page);
      await expect(page.getByTestId("composer-notice")).toHaveText("画像を送っています");
      up.release();
      await expect.poll(() => sendReqs(stack)).toEqual([{ text: "文", ids: ["up1.png", "up2.png"] }]);
      await page.waitForTimeout(300);
      expect(stack.sendMessageRequests.length).toBe(1);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toHaveValue("");
    });

    test("3b: text typed while waiting is not sent (the pressed text is), and stays in the field", async ({ page, stack }) => {
      const up = await setup(page, stack);
      up.hold = true;
      await pick(page, FILE);
      await page.getByTestId("composer-input").fill("押した文");
      await submit(page);
      await expect(page.getByTestId("composer-notice")).toHaveText("画像を送っています");
      await page.getByTestId("composer-input").press("End");
      await page.getByTestId("composer-input").pressSequentially("＋打ち足し");
      up.release();
      await expect.poll(() => sendReqs(stack)).toEqual([{ text: "押した文", ids: ["up1.png"] }]);
      await expect(page.getByTestId("composer-input")).toHaveValue("＋打ち足し");
    });

    test("4: a failed upload stays with its reason, retry and ×; send is stopped; retry works", async ({ page, stack }) => {
      const up = await setup(page, stack);
      up.fail = true;
      await pick(page, FILE);
      const err = page.getByTestId("composer-attachment-error");
      await expect(err).toBeVisible();
      await expect(err).toContainText("送れなかった（");
      await expect(page.getByTestId("composer-attachment-failed")).toBeVisible();
      await expect(page.getByTestId("composer-attachment-retry")).toHaveText("やり直す");
      await page.getByTestId("composer-input").fill("文");
      await submit(page);
      await expect(page.getByTestId("composer-notice")).toHaveText("送れなかった画像があります");
      await page.waitForTimeout(200);
      expect(stack.sendMessageRequests).toEqual([]);
      up.fail = false;
      await page.getByTestId("composer-attachment-retry").click();
      await expect(page.getByTestId("composer-attachment-error")).toHaveCount(0);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      await submit(page);
      await expect.poll(() => sendReqs(stack)).toEqual([{ text: "文", ids: ["up2.png"] }]);
      // × removes a failed one
      up.fail = true;
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment-error")).toBeVisible();
      await page.getByTestId("composer-attachment-remove").click();
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
    });

    test("5: a failed send keeps the text and the photo", async ({ page, stack }) => {
      await setup(page, stack);
      await page.route("**/graphql", async (r) => {
        if ((r.request().postData() ?? "").includes("sendMessage(")) return r.fulfill({ json: { data: { sendMessage: { result: "not_running" } } } });
        await r.fallback();
      });
      await pick(page, FILE);
      await page.getByTestId("composer-input").fill("残る文");
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      await submit(page);
      await expect(page.getByTestId("composer-notice")).toContainText("動いていない");
      await expect(page.getByTestId("composer-input")).toHaveValue("残る文");
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    });

    test("6: paste (image only), drop and pick behave the same; bad files are refused with a reason", async ({ page, stack }) => {
      await setup(page, stack);
      const input = page.getByTestId("composer-input");
      await input.click();
      await input.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "x.png", { type: "image/png" }));
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, png.toString("base64"));
      await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
      await input.evaluate((el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "d.png", { type: "image/png" }));
        el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, png.toString("base64"));
      await expect(page.getByTestId("composer-attachment")).toHaveCount(2);
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(3);
      // refused ones add no photo
      await pick(page, { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
      await expect(page.getByTestId("composer-notice")).toContainText("画像の型が違う");
      await pick(page, { name: "e.png", mimeType: "image/png", buffer: Buffer.alloc(0) });
      await expect(page.getByTestId("composer-notice")).toContainText("0 byte");
      await pick(page, { name: "h.heic", mimeType: "image/heic", buffer: Buffer.from("heic") });
      await expect(page.getByTestId("composer-notice")).toContainText("HEIC");
      await pick(page, { name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(21 * 1024 * 1024) });
      await expect(page.getByTestId("composer-notice")).toContainText("20MB");
      await expect(page.getByTestId("composer-attachment")).toHaveCount(3);
    });

    test("7: switching sessions keeps the text, photos, uploading and failed state", async ({ page, stack }) => {
      const up = await setup(page, stack);
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
      up.fail = true;
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment-error")).toBeVisible();
      up.fail = false;
      up.hold = true;
      await pick(page, FILE);
      await expect(page.getByTestId("composer-attachment-progress")).toBeVisible();
      await page.getByTestId("composer-input").fill("A の下書き");
      await go(page, OTHER);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(0);
      await go(page, CONV);
      await expect(page.getByTestId("composer-attachment")).toHaveCount(3);
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(1);
      await expect(page.getByTestId("composer-attachment-error")).toHaveCount(1);
      await expect(page.getByTestId("composer-input")).toHaveValue("A の下書き");
      up.release();
      await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
    });
  });
}

/** Small windows: the send button stays visible and tappable with photos in the frame. */
export function imageFitTests() {
  for (const vp of [{ width: 390, height: 400 }, { width: 390, height: 320 }]) {
    test.describe(`composer image fit ${vp.width}x${vp.height}`, () => {
      test.use({ viewport: vp });
      test("the send button shows and works with 3 photos", async ({ page, stack }) => {
        await setup(page, stack);
        await pick(page, FILE, FILE, FILE);
        await expect(page.getByTestId("composer-attachment")).toHaveCount(3);
        await expect(page.getByTestId("composer-attachment-progress")).toHaveCount(0);
        await page.getByTestId("composer-input").fill("文");
        const send = page.getByTestId("composer-send");
        await expect(send).toBeVisible();
        const b = (await send.boundingBox())!;
        expect(b.y).toBeGreaterThanOrEqual(0);
        expect(b.y + b.height).toBeLessThanOrEqual(vp.height);
        await send.click();
        await expect.poll(() => sendReqs(stack).length).toBe(1);
      });
    });
  }
}
