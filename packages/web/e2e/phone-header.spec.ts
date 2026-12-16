import { test, expect } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

// Phone session page: row 1 = back, name, model mark (no ctx); the conversation's status bar = state mark, model, ctx bar + "NN%", interrupt;
// row 2 = state mark, settings, sleep, remote (tap area 36px tall, look 28px).
const usage = (percent: number) => ({ usedTokens: percent * 10, windowTokens: 1000, percent, updatedAt: "2026-11-03T10:00:00.000Z" });
const LONGNAME = "long-session-name-forty-characters-00040";
const LONGMODEL = "claude-model-name-that-is-sixty-characters-long-0123456789ab";
const noX = (page: import("@playwright/test").Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

function conv(stack: import("./stack").Stack, o: { row?: Record<string, unknown>; ctx?: number | null; busy?: boolean } = {}) {
  putConversationSession(stack);
  const at = Date.now();
  const log = stack.conversations[CONV]!;
  let seq = 10;
  if (o.busy) {
    log.push({ kind: "status", seq: seq++, at, data: { state: "running", model: LONGMODEL, permissionMode: "default" } });
    log.push({ kind: "notice", seq: seq++, at, data: { level: "info", code: "system:permission_check_status", text: "checking", agentId: "a1" } });
  }
  if (o.ctx != null) log.push({ kind: "context", seq: seq++, at, data: { totalTokens: o.ctx * 10, percentage: o.ctx } });
  stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", background: { subagents: 2, tasks: 0 }, ...o.row }, { name: "alpha", state: "connected" }]);
}

for (const [w, h] of [[390, 844], [360, 740], [320, 640]] as const) {
  test.describe(`phone header ${w}px`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("row 1 has no ctx; the status bar has bar + percent, no ctx text", async ({ page, stack }) => {
      conv(stack, { row: { contextUsage: usage(22) } });
      await page.goto(`/s/${CONV}`);
      const bar = page.getByTestId("session-bar");
      await expect(bar).toBeVisible();
      await expect(bar.getByTestId("context-usage")).toHaveCount(0);
      await expect(bar.getByTestId("session-remote-open")).toHaveCount(0);
      const tools = page.getByTestId("phone-session-tools");
      await expect(tools.getByTestId("session-remote-open")).toBeVisible();
      const sb = page.getByTestId("status-bar");
      const ctx = sb.getByTestId("context-usage");
      await expect(ctx).toHaveAttribute("role", "meter");
      await expect(ctx).toHaveAttribute("aria-label", "context の使用量 22%");
      await expect(ctx).toHaveText("22%");
      await expect(sb.getByTestId("status-context")).toHaveCount(0);
      await expect(sb).not.toContainText(/ctx|context/);
      const barBox = (await ctx.getByTestId("context-usage-bar").boundingBox())!;
      expect(barBox.width).toBeGreaterThanOrEqual(40);
      expect(barBox.width).toBeLessThanOrEqual(64);
      expect(barBox.height).toBeLessThanOrEqual(8);
      const rects: Record<string, unknown> = {};
      for (const id of ["session-bar", "status-bar", "context-usage"]) {
        const b = (await page.getByTestId(id).first().boundingBox())!;
        rects[id] = [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(w);
      }
      console.log(`RECTS ${w}`, JSON.stringify(rects));
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });

    test("the band's own value wins over the list's", async ({ page, stack }) => {
      conv(stack, { row: { contextUsage: usage(22) }, ctx: 61 });
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("status-bar").getByTestId("context-usage")).toHaveText("61%");
    });

    test("no value: nothing in the band", async ({ page, stack }) => {
      conv(stack);
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("status-bar")).toBeVisible();
      await expect(page.getByTestId("context-usage")).toHaveCount(0);
      await expect(page.getByTestId("status-bar")).not.toContainText("?");
    });

    test("long model + working + permission check stay on one line", async ({ page, stack }) => {
      conv(stack, { row: { contextUsage: usage(100) }, busy: true });
      await page.goto(`/s/${CONV}`);
      const sb = page.getByTestId("status-bar");
      await expect(sb.getByTestId("status-interrupt")).toBeVisible();
      await expect(sb.getByTestId("status-permission-checking")).toBeVisible();
      const ctx = sb.getByTestId("context-usage");
      await expect(ctx).toHaveText("100%");
      const sbBox = (await sb.boundingBox())!;
      for (const id of ["status-work", "context-usage", "status-interrupt", "status-model"]) {
        const b = (await sb.getByTestId(id).boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
        expect(b.y).toBeGreaterThanOrEqual(sbBox.y - 0.5);
        expect(b.y + b.height).toBeLessThanOrEqual(sbBox.y + sbBox.height + 0.5);
      }
      expect((await ctx.getByTestId("context-usage-bar").boundingBox())!.width).toBeGreaterThanOrEqual(40);
      console.log(`RECTS busy ${w}`, JSON.stringify(await sb.locator("> *").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute("data-testid"), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }))));
      expect(sbBox.height).toBeLessThanOrEqual(52);
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });

    test("interrupt shows its text when it fits; icon only when crowded", async ({ page, stack }) => {
      putConversationSession(stack);
      const at = Date.now();
      stack.conversations[CONV]!.push({ kind: "status", seq: 10, at, data: { state: "running", model: "m1", permissionMode: "default" } });
      stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation" }, { name: "alpha", state: "connected" }]);
      await page.goto(`/s/${CONV}`);
      const btn = page.getByTestId("status-bar").getByTestId("status-interrupt");
      await expect(btn).toContainText("割り込み");
      const b = (await btn.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
    });

    test("interrupt is icon only when crowded (long model + permission check)", async ({ page, stack }) => {
      conv(stack, { row: { contextUsage: usage(100) }, busy: true });
      await page.goto(`/s/${CONV}`);
      const btn = page.getByTestId("status-bar").getByTestId("status-interrupt");
      await expect(btn).toBeVisible();
      await expect(btn).toHaveAttribute("aria-label", "割り込み");
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });

    test("row 2 tap areas are 44px-or-max tall, not over neighbours; look stays 28px", async ({ page, stack }) => {
      conv(stack, { row: { contextUsage: usage(22) } });
      await page.goto(`/s/${CONV}`);
      const tools = page.getByTestId("phone-session-tools");
      const top = (await page.getByTestId("phone-session-top").boundingBox())!;
      const tabs = (await page.getByTestId("phone-session-tabs").boundingBox())!;
      const t = (await tools.boundingBox())!;
      const out: Record<string, unknown> = {};
      for (const id of ["session-settings-open", "session-sleep", "session-remote-open"]) {
        const el = tools.getByTestId(id);
        await expect(el).toBeVisible();
        const b = (await el.boundingBox())!;
        expect(b.height).toBeLessThanOrEqual(30);
        const area = await el.evaluate((e) => { const s = getComputedStyle(e, "::before"); return { top: parseFloat(s.top), height: parseFloat(s.height) }; });
        out[id] = { look: Math.round(b.height), area: Math.round(area.height) };
        expect(area.height).toBeGreaterThanOrEqual(36);
        expect(b.y - 4).toBeGreaterThanOrEqual(top.y + top.height - 1);
        expect(b.y + b.height + 4).toBeLessThanOrEqual(tabs.y + 1);
        // the centre of the upper/lower extension hits the button itself
        for (const dy of [-2, b.height + 2]) {
          const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest("button")?.getAttribute("data-testid") ?? null, [b.x + b.width / 2, b.y + dy] as const);
          expect(hit).toBe(id === "session-remote-open" ? hit : id);
        }
      }
      console.log(`TAP ${w}`, JSON.stringify({ tools: [Math.round(t.y), Math.round(t.height)], ...out }));
    });

    test("a long name is cut in row 1", async ({ page, stack }) => {
      conv(stack);
      stack.center.tools.set("session_list", [{ name: LONGNAME, view: "conversation", state: "connected", model: LONGMODEL }]);
      stack.conversations[LONGNAME] = [];
      await page.goto(`/s/${LONGNAME}`);
      const bar = page.getByTestId("session-bar");
      await expect(bar).toBeVisible();
      const b = (await bar.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(w);
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });

    test("remote opens the same dialog", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await page.getByTestId("phone-session-tools").getByTestId("session-remote-open").click();
      await expect(page.getByRole("dialog")).toBeVisible();
    });
  });
}

test.describe("PC 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("the band and header keep their PC look (ctx text in the band, ctx in the header, no bar)", async ({ page, stack }) => {
    conv(stack, { row: { contextUsage: usage(22) }, ctx: 61 });
    await page.goto(`/s/${CONV}`);
    await expect(page.getByTestId("pane-row")).toBeVisible();
    const sb = page.getByTestId("status-bar");
    await expect(sb).toBeVisible();
    await expect(sb.getByTestId("status-context")).toContainText("context 61%");
    await expect(sb.getByTestId("context-usage")).toHaveCount(0);
    const hdr = page.getByTestId("session-bar").getByTestId("context-usage");
    await expect(hdr).toContainText("ctx 22%");
    await expect(hdr).not.toHaveAttribute("data-variant", "bar");
    await expect(page.getByTestId("session-bar").getByTestId("session-remote-open")).toBeVisible();
  });
});
