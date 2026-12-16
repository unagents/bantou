import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions, openPhoneName } from "./fixtures";

// Phone top row: back | slide (name face <-> actions face) | toggle. Starts on the name face; toggle or flick switches.
const noX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const slide = (page: Page) => page.getByTestId("phone-header-slide");
const face = (page: Page) => slide(page).getAttribute("data-face");
const rect = async (page: Page, id: string) => { const b = (await page.getByTestId(id).boundingBox())!; return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };

/** A one-finger drag by dispatching touch events without `new Touch` (works in Chromium and WebKit). `from` picks the element the finger starts on. */
async function flick(page: Page, dx: number, dy = 0, opts: { ms?: number; from?: string } = {}) {
  await page.getByTestId(opts.from ?? "phone-header-slide").evaluate(async (el, { dx, dy, ms }) => {
    const r = el.getBoundingClientRect();
    const x0 = r.left + r.width / 2, y0 = r.top + r.height / 2;
    const mk = (type: string, x: number, y: number) => {
      const t = { identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y };
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const end = type === "touchend";
      Object.defineProperty(ev, "touches", { value: end ? [] : [t] });
      Object.defineProperty(ev, "targetTouches", { value: end ? [] : [t] });
      Object.defineProperty(ev, "changedTouches", { value: [t] });
      el.dispatchEvent(ev);
    };
    mk("touchstart", x0, y0);
    const steps = 6;
    for (let i = 1; i <= steps; i++) {
      mk("touchmove", x0 + (dx * i) / steps, y0 + (dy * i) / steps);
      await new Promise((res) => setTimeout(res, ms / steps));
    }
    mk("touchend", x0 + dx, y0 + dy);
  }, { dx, dy, ms: opts.ms ?? 120 });
  await page.waitForTimeout(260);
}

for (const [w, h] of [[390, 844], [360, 740], [320, 640]] as const) {
  test.describe(`phone header slide ${w}px`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true });

    test("starts on the name; the toggle slides to the actions and back", async ({ page, stack }) => {
      stack.setSessions(["alpha", "beta"]);
      await page.goto("/s/alpha");
      const t = page.getByTestId("phone-header-toggle");
      expect(await face(page)).toBe("name");
      await expect(t).toHaveAttribute("aria-label", "操作を出す");
      await expect(t).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("phone-header-name-face")).not.toHaveAttribute("inert", "");
      await expect(page.getByTestId("phone-session-tools")).toHaveAttribute("inert", "");
      expect(await page.getByTestId("phone-session-top").evaluate((e) => e.getBoundingClientRect().height)).toBe(44);
      const nameRects = { top: await rect(page, "phone-session-top"), bar: await rect(page, "session-bar"), toggle: await rect(page, "phone-header-toggle") };
      await expect(page.getByTestId("phone-session-tools")).toHaveCount(1);
      await t.click();
      expect(await face(page)).toBe("actions");
      await expect(t).toHaveAttribute("aria-label", "名前に戻す");
      await expect(t).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByTestId("phone-header-name-face")).toHaveAttribute("inert", "");
      await page.waitForTimeout(260);
      const vp = (await slide(page).boundingBox())!;
      const rects: Record<string, number[]> = {};
      for (const id of ["session-settings-open", "session-sleep", "session-remote-open", "web-back", "phone-header-toggle"]) {
        const b = (await page.getByTestId(id).boundingBox())!;
        rects[id] = [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
        expect(b.height).toBeGreaterThanOrEqual(44);
        expect(b.width).toBeGreaterThanOrEqual(44);
        expect(b.x).toBeGreaterThanOrEqual(vp.x - 0.5 - (id === "web-back" || id === "phone-header-toggle" ? 100 : 0));
        expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
      }
      const ws = ["session-settings-open", "session-sleep", "session-remote-open"].map((id) => rects[id]![2]!);
      expect(Math.max(...ws) - Math.min(...ws)).toBeLessThanOrEqual(2);
      // labels are not cut
      for (const id of ["session-settings-open", "session-sleep", "session-remote-open"]) expect(await page.getByTestId(id).evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      console.log(`SLIDE ${w}`, JSON.stringify({ nameFace: nameRects, actionsFace: rects }));
      expect(await noX(page)).toBeLessThanOrEqual(0);
      await t.click();
      expect(await face(page)).toBe("name");
      await expect(page.getByTestId("session-bar-name")).toBeVisible();
    });

    test("no second row: the tabs follow the top row directly", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      const top = (await page.getByTestId("phone-session-top").boundingBox())!;
      const tabs = (await page.getByTestId("phone-session-tabs").boundingBox())!;
      expect(tabs.y - (top.y + top.height)).toBeLessThanOrEqual(1);
    });

    test("flick left / right switches; a short move returns; a vertical move does not switch", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await flick(page, -8);
      expect(await face(page)).toBe("name");
      await flick(page, -10, 60);
      expect(await face(page)).toBe("name");
      await flick(page, -Math.round(w * 0.5));
      expect(await face(page)).toBe("actions");
      await flick(page, 8);
      expect(await face(page)).toBe("actions");
      await flick(page, 10, 60);
      expect(await face(page)).toBe("actions");
      await flick(page, Math.round(w * 0.5));
      expect(await face(page)).toBe("name");
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });

    test("a flick that ends over a button does not press it; a tap does", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await openPhoneActions(page);
      await flick(page, 30);
      await flick(page, -30);
      await page.waitForTimeout(450);
      await openPhoneActions(page);
      await flick(page, Math.round(w * 0.5));
      expect(await face(page)).toBe("name");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await openPhoneActions(page);
      await page.getByTestId("session-settings-open").tap();
      await expect(page.getByRole("dialog")).toBeVisible();
    });

    test("the three actions open what they did before", async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", backgroundKnown: false }]);
      await page.goto("/s/alpha");
      await openPhoneActions(page);
      await page.getByTestId("session-remote-open").click();
      await expect(page.getByTestId("remote-dialog-body")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      // after a dialog the actions face stays
      expect(await face(page)).toBe("actions");
      await page.getByTestId("session-sleep").click();
      await expect(page.getByTestId("sleep-confirm-continue")).toBeVisible();
      await page.getByTestId("sleep-confirm-cancel").click();
      await page.getByTestId("session-settings-open").click();
      await expect(page.getByTestId("settings-instructions")).toBeVisible();
    });

    test("another session and a reload start on the name", async ({ page, stack }) => {
      stack.setSessions(["alpha", "beta"]);
      await page.goto("/s/alpha");
      await openPhoneActions(page);
      await page.goto("/s/beta");
      expect(await face(page)).toBe("name");
      await openPhoneActions(page);
      await page.reload();
      expect(await face(page)).toBe("name");
      await openPhoneName(page);
    });
  });
}

test.describe("PC and iPad landscape keep their look", () => {
  for (const [w, h] of [[1440, 900], [1180, 820]] as const) {
    test(`${w}x${h}: no slide header`, async ({ page, stack }) => {
      await page.setViewportSize({ width: w, height: h });
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await expect(page.getByTestId("pane-row")).toBeVisible();
      await expect(page.getByTestId("phone-header-toggle")).toHaveCount(0);
      await expect(page.getByTestId("session-bar").getByTestId("session-remote-open")).toBeVisible();
    });
  }
});

test.describe("phone header: rotation, names, relogin, flick taps", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const inView = async (page: Page, id: string, w: number) => {
    const b = (await page.getByTestId(id).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
  };

  test("rotation keeps the face", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    for (const open of [false, true]) {
      if (open) await openPhoneActions(page);
      for (const [w, h] of [[844, 390], [390, 844]] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(300);
        expect(await face(page)).toBe(open ? "actions" : "name");
        await inView(page, "phone-header-toggle", w);
        const id = open ? "session-settings-open" : "session-bar-name";
        const b = (await page.getByTestId(id).boundingBox())!;
        const vp = (await slide(page).boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(vp.x - 0.5);
        expect(b.x + b.width).toBeLessThanOrEqual(vp.x + vp.width + 0.5);
      }
    }
  });

  test("names are not cut", async ({ page, stack }) => {
    for (const n of ["bantou", "bantou-cap", "openspec-mcp", "agent-messenger", "auctioneer"]) {
      stack.setSessions([n]);
      for (const w of [320, 360, 375, 390, 402]) {
        await page.setViewportSize({ width: w, height: 740 });
        await page.goto(`/s/${n}`);
        const ok = await page.getByTestId("session-bar-name").evaluate((e) => e.scrollWidth <= e.clientWidth);
        expect(ok, `${n} @${w}`).toBe(true);
      }
    }
  });

  test("a tap right after a flick works; a flick from the toggle switches", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    await flick(page, -Math.round(390 * 0.5));
    expect(await face(page)).toBe("actions");
    await page.getByTestId("phone-header-toggle").tap();
    expect(await face(page)).toBe("name");
    await flick(page, -Math.round(390 * 0.5), 0, { from: "phone-header-toggle" });
    expect(await face(page)).toBe("actions");
  });
});
