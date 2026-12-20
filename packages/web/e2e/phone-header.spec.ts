import { test, expect, openPhoneActions } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

// Phone session page: row 1 = back, name, model mark (no ctx); the conversation's status bar = state mark, model, ctx bar + "NN%", interrupt;
// the top row slides between the name face and the actions face (see phone-header-slide.spec.ts); no second row.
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
      await openPhoneActions(page);
      await expect(page.getByTestId("phone-session-tools").getByTestId("session-remote-open")).toBeVisible();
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
      await expect(sb.getByTestId("status-interrupt")).toHaveCount(0);
      await expect(page.getByTestId("composer-interrupt")).toBeEnabled();
      await expect(sb.getByTestId("status-permission-checking")).toBeVisible();
      const ctx = sb.getByTestId("context-usage");
      await expect(ctx).toHaveText("100%");
      const sbBox = (await sb.boundingBox())!;
      for (const id of ["status-work", "context-usage", "status-model"]) {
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
      await expect(page.getByTestId("status-bar").getByTestId("status-interrupt")).toHaveCount(0);
      const btn = page.getByTestId("composer-interrupt");
      await expect(btn).toBeEnabled();
      const b = (await btn.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
      console.log(`RECTS normal ${w}`, JSON.stringify(await page.getByTestId("status-bar").locator("> *").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute("data-testid"), Math.round(r.x), Math.round(r.width)]; }))));
    });

    test("interrupt is icon only when crowded (long model + permission check)", async ({ page, stack }) => {
      conv(stack, { row: { contextUsage: usage(100) }, busy: true });
      await page.goto(`/s/${CONV}`);
      const btn = page.getByTestId("composer-interrupt");
      await expect(btn).toBeEnabled();
      await expect(btn).toHaveAttribute("aria-label", "割り込み");
      await expect(page.getByTestId("status-bar").getByTestId("status-interrupt")).toHaveCount(0);
      expect((await page.getByTestId("status-bar").getByTestId("status-model").boundingBox())!.width).toBeGreaterThanOrEqual(47.5);
      expect(await noX(page)).toBeLessThanOrEqual(0);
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
      await openPhoneActions(page);
      await page.getByTestId("phone-session-tools").getByTestId("session-remote-open").click();
      await expect(page.getByRole("dialog")).toBeVisible();
    });
  });
}

// Matrix: widths x states. Nothing overflows; the interrupt button is >= 44x44, fully visible and taps; only the model name may be cut.
type St = { name: string; work: boolean; perm: boolean; sub: number; bg: number; queued: number; model?: string; ctx?: number };
const STATES: St[] = [
  { name: "idle", work: false, perm: false, sub: 0, bg: 0, queued: 0, ctx: 22 },
  { name: "working", work: true, perm: false, sub: 0, bg: 0, queued: 0, ctx: 22, model: "m1" },
  { name: "perm", work: true, perm: true, sub: 0, bg: 0, queued: 0, ctx: 22, model: "m1" },
  { name: "sub2", work: true, perm: false, sub: 2, bg: 0, queued: 0, ctx: 22, model: "m1" },
  { name: "bg1", work: true, perm: false, sub: 0, bg: 1, queued: 0, ctx: 22, model: "m1" },
  { name: "queued1", work: true, perm: false, sub: 0, bg: 0, queued: 1, ctx: 22, model: "m1" },
  { name: "all-long", work: true, perm: true, sub: 2, bg: 1, queued: 1, ctx: 100, model: LONGMODEL },
];
for (const w of [320, 360, 375, 390, 402, 430]) {
  test.describe(`phone band matrix ${w}px`, () => {
    test.use({ viewport: { width: w, height: 740 } });
    for (const st of STATES) {
      test(`${st.name}`, async ({ page, stack }) => {
        putConversationSession(stack);
        const at = Date.now();
        const log = stack.conversations[CONV]!;
        let seq = 10;
        if (st.work) log.push({ kind: "status", seq: seq++, at, data: { state: "running", model: st.model, permissionMode: "default" } });
        if (st.perm) log.push({ kind: "notice", seq: seq++, at, data: { level: "info", code: "system:permission_check_status", text: "checking", agentId: "a1" } });
        for (let i = 0; i < st.queued; i++) log.push({ kind: "user_message", seq: seq++, at, data: { text: "q", from: { kind: "desktop" }, queued: true } });
        if (st.ctx != null) log.push({ kind: "context", seq: seq++, at, data: { totalTokens: st.ctx * 10, percentage: st.ctx } });
        stack.center.tools.set("session_list", [{ name: CONV, state: "connected", view: "conversation", background: { subagents: st.sub, tasks: st.bg } }, { name: "alpha", state: "connected" }]);
        await page.goto(`/s/${CONV}`);
        const sb = page.getByTestId("status-bar");
        await expect(sb).toBeVisible();
        if (st.ctx != null) await expect(sb.getByTestId("context-usage")).toBeVisible();
        const sbBox = (await sb.boundingBox())!;
        const kids = await sb.evaluate((root) => {
          const out: { id: string; x: number; y: number; r: number; b: number; cut: boolean; text: string }[] = [];
          for (const e of root.querySelectorAll<HTMLElement>("[data-testid]")) {
            if (e === root) continue;
            const r = e.getBoundingClientRect();
            out.push({ id: e.getAttribute("data-testid")!, x: r.x, y: r.y, r: r.right, b: r.bottom, cut: e.scrollWidth > e.clientWidth + 0.5, text: e.textContent ?? "" });
          }
          return out;
        });
        for (const k of kids) {
          expect(k.x, `${k.id} left`).toBeGreaterThanOrEqual(-0.5);
          expect(k.r, `${k.id} right`).toBeLessThanOrEqual(w + 0.5);
          if (k.id !== "status-model") expect(k.cut, `${k.id} cut text "${k.text}"`).toBe(false);
        }
        const rows = kids.filter((k) => !["context-usage-bar"].includes(k.id));
        for (const k of rows) expect(k.b, `${k.id} bottom`).toBeLessThanOrEqual(sbBox.y + sbBox.height + 0.5);
        // no overlap between siblings that sit on the band's top level
        const top = await sb.evaluate((root) => {
          const list: { id: string; x: number; r: number }[] = [];
          const walk = (el: Element) => {
            for (const c of Array.from(el.children)) {
              const h = c as HTMLElement;
              if (getComputedStyle(h).display === "contents" || h.dataset.testid === undefined && h.children.length) { walk(h); continue; }
              const r = h.getBoundingClientRect();
              list.push({ id: h.dataset.testid ?? h.tagName, x: r.x, r: r.right });
            }
          };
          walk(root);
          return list.sort((a, b) => a.x - b.x);
        });
        for (let i = 1; i < top.length; i++) expect(top[i]!.x, `${top[i - 1]!.id} / ${top[i]!.id} overlap`).toBeGreaterThanOrEqual(top[i - 1]!.r - 0.5);
        if (st.work) {
          await expect(sb.getByTestId("status-interrupt")).toHaveCount(0);
          const btn = page.getByTestId("composer-interrupt");
          await expect(btn).toBeEnabled();
          const b = (await btn.boundingBox())!;
          expect(b.width).toBeGreaterThanOrEqual(43.5);
          expect(b.height).toBeGreaterThanOrEqual(43.5);
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width).toBeLessThanOrEqual(w + 0.5);
          expect(sbBox.height).toBeLessThanOrEqual(52.5);
          // tap: the Interrupt mutation is sent (answered here, the fake center has no such field)
          let sent = false;
          await page.route((u) => /graphql/.test(u.pathname), async (route) => {
            if (/mutation Interrupt/.test(route.request().postData() ?? "")) {
              sent = true;
              await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { interrupt: true } }) });
            } else await route.fallback();
          });
          await btn.click();
          await expect.poll(() => sent).toBe(true);
        } else {
          expect(sbBox.height).toBeLessThanOrEqual(24.5);
        }
        if (st.perm || st.sub || st.bg || st.queued) {
          for (const id of ["status-permission-checking", "status-background", "status-queued"]) {
            for (const el of await sb.getByTestId(id).all()) {
              const t = (await el.textContent())?.trim() ?? "";
              const label = await el.getAttribute("aria-label");
              expect(t.length > 2 ? t : label, id).toBeTruthy();
            }
          }
        }
        expect(await noX(page)).toBeLessThanOrEqual(0);
        console.log(`MATRIX ${w} ${st.name}`, await sb.getAttribute("data-level"), JSON.stringify(kids.map((k) => [k.id, Math.round(k.x), Math.round(k.r - k.x)])), `h=${Math.round(sbBox.height)}`);
      });
    }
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

// JAI (#23): "ctx 12.4K" at the meter's place in the status band (phone) / in the session bar (PC). No meter, percent, window or warning colour; the value is shown once.
const jaiUsage = (tokens: number) => ({ usedTokens: tokens, windowTokens: null, percent: null, updatedAt: "2026-11-03T10:00:00.000Z" });
const NAME = "JAIの直近の入力: 12,440トークン";
for (const [w, h] of [[390, 844], [320, 640]] as const) {
  test.describe(`phone header JAI ${w}px`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("ctx 12.4K in the band: reading name, no meter / percent, no second copy, fits", async ({ page, stack }) => {
      conv(stack, { row: { agent: "jai", contextUsage: jaiUsage(12_440) }, busy: true });
      await page.goto(`/s/${CONV}`);
      const sb = page.getByTestId("status-bar");
      const ctx = sb.getByTestId("context-usage");
      await expect(ctx).toHaveText("ctx 12.4K");
      await expect(ctx).toHaveAttribute("aria-label", NAME);
      await expect(ctx).toHaveAttribute("title", NAME);
      await expect(page.locator('[role="meter"], [role="progressbar"]')).toHaveCount(0);
      await expect(ctx).not.toContainText("%");
      await expect(sb.getByTestId("status-context")).toHaveCount(0);
      await expect(page.getByTestId("session-bar").getByTestId("context-usage")).toHaveCount(0);
      await expect(page.getByText("12.4K")).toHaveCount(1);
      const b = (await ctx.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(w);
      const g = (await sb.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(g.x + g.width + 0.5);
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });

    test("no value (null, or with a window / percent): nothing in the band and the band still fits", async ({ page, stack }) => {
      conv(stack, { row: { agent: "jai", contextUsage: null }, busy: true });
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("status-bar")).toBeVisible();
      await expect(page.getByTestId("context-usage")).toHaveCount(0);
      expect(await noX(page)).toBeLessThanOrEqual(0);
      conv(stack, { row: { agent: "jai", contextUsage: usage(22) }, busy: true });
      await page.goto(`/s/${CONV}`);
      await expect(page.getByTestId("status-bar")).toBeVisible();
      await expect(page.getByTestId("context-usage")).toHaveCount(0);
      expect(await noX(page)).toBeLessThanOrEqual(0);
    });
  });
}

test.describe("PC width JAI", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("ctx 12.4K only in the session bar; the band has no context text", async ({ page, stack }) => {
    conv(stack, { row: { agent: "jai", contextUsage: jaiUsage(12_440) }, ctx: 61 });
    await page.goto(`/s/${CONV}`);
    await expect(page.getByTestId("pane-row")).toBeVisible();
    const hdr = page.getByTestId("session-bar").getByTestId("context-usage");
    await expect(hdr).toHaveText("ctx 12.4K");
    await expect(hdr).toHaveAttribute("aria-label", NAME);
    const sb = page.getByTestId("status-bar");
    await expect(sb).toBeVisible();
    await expect(sb.getByTestId("status-context")).toHaveCount(0);
    await expect(sb.getByTestId("context-usage")).toHaveCount(0);
    await expect(page.locator('[role="meter"], [role="progressbar"]')).toHaveCount(0);
    await expect(page.getByTestId("session-bar").getByTestId("session-remote-open")).toBeVisible();
  });
});
