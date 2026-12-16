import type { Page } from "@playwright/test";
import { test, expect, openPhoneActions, openPhoneName } from "./fixtures";
import type { Stack } from "./stack";

// The phone top row (44px): name face and actions face fit at every width, with no overlap and no cut; rotation; relogin variants.
const NAMES = ["bantou", "bantou-cap", "openspec-mcp", "agent-messenger", "auctioneer", "long-session-name-forty-characters-00040"];
const WIDTHS = [320, 360, 375, 390, 402, 430];
type R = { x: number; y: number; w: number; h: number };
const rect = async (page: Page, id: string): Promise<R> => { const b = (await page.getByTestId(id).first().boundingBox())!; return { x: b.x, y: b.y, w: b.width, h: b.height }; };
const overlap = (a: R, b: R) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
function noOverlap(rs: Record<string, R>) {
  const k = Object.keys(rs);
  for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) expect(overlap(rs[k[i]!]!, rs[k[j]!]!), `${k[i]} x ${k[j]}`).toBe(false);
}
const noX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

function seed(stack: Stack, name: string, o: { relogin?: boolean; running?: number } = {}) {
  stack.center.tools.set("session_list", [{ name, state: "connected", model: null, effectiveModel: "opus", ...(o.relogin ? { auth: "login_required" } : {}) }] as never);
  stack.center.tools.set("remote_list", Array.from({ length: o.running ?? 0 }, (_, i) => ({ remote_id: `r${i}`, session: name, server: "s", state: "running", createdAt: "2026-11-03T10:00:00.000Z" })) as never);
}

/** The name face: name never overlaps the mark / key / back / toggle; a fitting name is not cut, only the 40-char one is. */
async function checkName(page: Page, name: string, relogin: boolean) {
  await openPhoneName(page);
  const slide = await rect(page, "phone-header-slide");
  const rs: Record<string, R> = { back: await rect(page, "web-back"), name: await rect(page, "session-bar-name"), toggle: await rect(page, "phone-header-toggle") };
  const nameCut = await page.getByTestId("session-bar-name").evaluate((e) => e.scrollWidth > e.clientWidth);
  if (name.length >= 40) expect(nameCut).toBe(true); else expect(nameCut, `${name} is cut`).toBe(false);
  const box = page.getByTestId("session-model-mark-box");
  if (!relogin) {
    const m = await rect(page, "session-model-mark");
    const shown = (await box.getAttribute("inert")) === null;
    if (shown) { rs.mark = m; expect(m.x + m.w).toBeLessThanOrEqual(slide.x + slide.w + 0.5); }
    else await expect(page.getByTestId("session-model-mark")).toBeHidden();
  } else {
    await expect(box).toHaveCount(0);
    const key = await rect(page, "phone-relogin-face");
    expect(key.w).toBeCloseTo(44, 0);
    expect(key.h).toBeGreaterThanOrEqual(43.5);
    expect(key.x + key.w).toBeLessThanOrEqual(slide.x + slide.w + 0.5);
    rs.key = key;
  }
  for (const r of Object.values(rs)) expect(r.x).toBeGreaterThanOrEqual(0);
  noOverlap(rs);
  expect(await noX(page)).toBeLessThanOrEqual(0);
}

/** The actions face: every button inside the slide, no overlap, no cut text. */
async function checkActions(page: Page, relogin: boolean) {
  await openPhoneActions(page);
  const slide = await rect(page, "phone-header-slide");
  const ids = ["session-settings-open", "session-sleep", "session-remote-open", ...(relogin ? ["phone-relogin-open"] : [])];
  const rs: Record<string, R> = { back: await rect(page, "web-back"), toggle: await rect(page, "phone-header-toggle") };
  for (const id of ids) {
    const r = await rect(page, id);
    expect(r.x, id).toBeGreaterThanOrEqual(slide.x - 0.5);
    expect(r.x + r.w, id).toBeLessThanOrEqual(slide.x + slide.w + 0.5);
    expect(r.y + r.h, id).toBeLessThanOrEqual(44.5);
    expect(r.h, id).toBeGreaterThanOrEqual(43.5);
    const cut = await page.getByTestId(id).evaluate((e) => [e, ...e.querySelectorAll("*")].some((c) => c.scrollWidth > c.clientWidth + 1));
    expect(cut, `${id} cut`).toBe(false);
    rs[id] = r;
  }
  noOverlap(rs);
  expect(await noX(page)).toBeLessThanOrEqual(0);
}

for (const w of WIDTHS) {
  test.describe(`phone header fit ${w}px`, () => {
    test.use({ viewport: { width: w, height: 740 }, hasTouch: true });
    for (const name of NAMES) {
      test(`name face: ${name}`, async ({ page, stack }) => {
        seed(stack, name);
        await page.goto(`/s/${name}`);
        await expect(page.getByTestId("session-bar-name")).toBeVisible();
        await checkName(page, name, false);
      });
    }
    for (const running of [0, 2, 12]) {
      test(`actions face: remote count ${running || "none"}`, async ({ page, stack }) => {
        seed(stack, "bantou", { running });
        await page.goto("/s/bantou");
        if (running) await expect(page.getByTestId("session-remote-open").first()).toHaveAttribute("data-running", String(running), { timeout: 15000 });
        await checkActions(page, false);
      });
    }
    test("relogin: key button on the name face, four on the actions face (count 12), tap opens the login", async ({ page, stack }) => {
      seed(stack, "agent-messenger", { relogin: true, running: 12 });
      await page.goto("/s/agent-messenger");
      await expect(page.getByTestId("phone-relogin-face")).toBeVisible();
      await checkName(page, "agent-messenger", true);
      await checkActions(page, true);
      await expect(page.getByTestId("session-remote-running")).toHaveText("12");
      await openPhoneName(page);
      await page.getByTestId("phone-relogin-face").click();
      await expect(page.getByTestId("login-dialog").or(page.getByTestId("agent-relogin-dialog")).first()).toBeVisible();
    });
  });
}

test.describe("phone header rotation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const [label, relogin, face] of [["name face", false, "name"], ["actions face", false, "actions"], ["relogin name face", true, "name"], ["relogin actions face", true, "actions"]] as const) {
    test(label, async ({ page, stack }) => {
      seed(stack, "openspec-mcp", { relogin, running: 12 });
      await page.goto("/s/openspec-mcp");
      await expect(page.getByTestId("session-bar-name")).toBeAttached();
      for (const [w, h] of [[390, 844], [844, 390], [390, 844]] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(300);
        if (face === "name") await checkName(page, "openspec-mcp", relogin); else await checkActions(page, relogin);
        expect(await page.getByTestId("phone-header-slide").getAttribute("data-face")).toBe(face);
      }
    });
  }
});
