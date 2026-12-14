import { test, expect } from "./fixtures";

// A dropped file gets the paste's check (type, 20MB) before it is read: nothing is uploaded, the paste's notice shows.
test.describe("dropped files are checked like a paste", () => {
  for (const [label, name, type, size, notice] of [
    ["over 20MB", "big.png", "image/png", 20 * 1024 * 1024 + 1, "20MB を超えている"],
    ["not an image", "a.txt", "text/plain", 3, "画像の型が違う"],
  ] as const) {
    test(label, async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await expect(page.getByTestId("conversation-session")).toBeVisible();
      let uploads = 0;
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions/alpha/attachments") uploads++;
      });
      const dt = await page.evaluateHandle(([n, t, s]) => {
        const d = new DataTransfer();
        d.items.add(new File([new Uint8Array(s)], n, { type: t }));
        return d;
      }, [name, type, size] as const);
      await page.getByTestId("conversation-session").dispatchEvent("drop", { dataTransfer: dt });
      await expect(page.getByText(notice).first()).toBeVisible();
      expect(uploads).toBe(0);
    });
  }
});
