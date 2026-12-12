import { test, expect } from "./fixtures";

// The file picker being open is not "sending": the count starts when the files arrive. Nothing ends a pick on focus or
// on a timer, so a "change" that comes seconds late (a phone fetching or converting a photo) still attaches its file.
test.beforeEach(async ({ page }) => {
  // Stand in for a picker that opens and closes without events of its own; the test fires them.
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

test("a change that comes 3s after the window's focus still attaches the file", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await page.getByTestId("terminal-attach").click();
  const input = page.getByTestId("attach-file-input");
  await expect(input).toHaveCount(1);
  await expect(page.getByTestId("terminal-sending")).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(3000);
  await expect(input).toHaveCount(1);
  const upload = page.waitForRequest((r) => r.url().includes("/attachments") && r.method() === "POST");
  await input.setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: png });
  await upload;
  await expect(input).toHaveCount(0);
});

test("a pick closed without a cancel event leaves no sending note and can be picked again", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await page.getByTestId("terminal-attach").click();
  await expect(page.getByTestId("attach-file-input")).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("terminal-sending")).toHaveCount(0);
  // The next pick has its own input; the earlier one stays for a "change" that may still come.
  await page.getByTestId("terminal-attach").click();
  await expect(page.getByTestId("attach-file-input")).toHaveCount(2);
  const upload = page.waitForRequest((r) => r.url().includes("/attachments") && r.method() === "POST");
  await page.getByTestId("attach-file-input").last().setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: png });
  await upload;
  await expect(page.getByTestId("attach-file-input")).toHaveCount(1);
});

test("a late change of the first pick still uploads its file after a second pick", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  const uploads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/attachments") && r.method() === "POST") uploads.push(r.url());
  });
  // First pick: its change is late (not fired yet) when the second pick starts.
  await page.getByTestId("terminal-attach").click();
  await expect(page.getByTestId("attach-file-input")).toHaveCount(1);
  await page.getByTestId("terminal-attach").click();
  await expect(page.getByTestId("attach-file-input")).toHaveCount(2);
  await page.getByTestId("attach-file-input").last().setInputFiles({ name: "second.png", mimeType: "image/png", buffer: png });
  await expect.poll(() => uploads.length).toBe(1);
  // The first pick's change arrives now: its file goes too, to the session it was started for.
  await page.getByTestId("attach-file-input").first().setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
  await expect.poll(() => uploads.length).toBe(2);
  expect(uploads.every((u) => u.includes("/sessions/alpha/"))).toBe(true);
  await expect(page.getByTestId("attach-file-input")).toHaveCount(0);
});

test("a pick cancelled with the cancel event clears its input and can be picked again", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  await page.goto("/s/alpha");
  await expect(page.locator(".xterm").first()).toBeVisible();
  await page.getByTestId("terminal-attach").click();
  await page.getByTestId("attach-file-input").dispatchEvent("cancel");
  await expect(page.getByTestId("attach-file-input")).toHaveCount(0);
  await expect(page.getByTestId("terminal-sending")).toHaveCount(0);
  await page.getByTestId("terminal-attach").click();
  await expect(page.getByTestId("attach-file-input")).toHaveCount(1);
});
