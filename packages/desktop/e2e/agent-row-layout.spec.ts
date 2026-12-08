import type { Locator, Page } from "@playwright/test";

import { expect, sideRow, test } from "./fixtures";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Mock = {
  centerSessions: Record<string, unknown>[];
  centerAgents: Record<string, unknown>[];
  centerSessionsChanged: (reason?: string | null, name?: string | null) => void;
};
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(
    ([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A | undefined],
  ) as Promise<T>;

const CODEX_CAPS = { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "frozen-at-conversation-start" };
const NAME16 = "cx-session-abcdef"; // 16 chars after "cx-" prefix is 3 + 14
const putSession = (page: Page, e: Record<string, unknown>) =>
  withMock(page, (m, x) => {
    m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x });
    m.centerSessionsChanged("changed", x.name as string);
  }, e);

const nameOf = (row: Locator) => row.locator("[data-testid=side-row-name], span.truncate").first();
/** How many of the name's characters are drawn (width ratio; the font is not monospaced, so this is approximate). */
const visibleChars = (name: Locator) =>
  name.evaluate((el) => {
    const e = el as HTMLElement;
    return Math.floor((Math.min(e.clientWidth, e.scrollWidth) / e.scrollWidth) * (e.textContent ?? "").length);
  });
const rects = (row: Locator) =>
  row.evaluate((li) => {
    const r = (e: Element) => {
      const b = e.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    };
    const btn = li.querySelector("[data-testid=side-row]") ?? li;
    const items = Array.from(btn.querySelectorAll("[data-testid=agent-mark], [data-testid=side-unusable], [data-testid=side-sleeping], [data-testid=session-activity]")).map(r);
    const others = Array.from(li.querySelectorAll("button:not([data-testid=side-row])")).map(r);
    return { row: r(li), btn: r(btn), items, others };
  });
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

for (const [label, path] of [["default side width", null], ["minimum side width (160)", '{"v":1,"side":160,"middle":420}']] as const) {
  test(`codex row at 1280, ${label}: the name stays readable, badges sit on a second line, nothing overlaps`, async ({ page }) => {
    if (path) await page.addInitScript((v) => localStorage.setItem("bantou.paneWidths", v), path);
    await page.goto("/");
    await putSession(page, { name: NAME16, agent: "codex", capabilities: CODEX_CAPS, sleeping: true });
    await putSession(page, { name: "cx-gone-0123456", agent: "codex", capabilities: null, lastError: "not installed", state: "error", sleeping: true });
    for (const n of [NAME16, "cx-gone-0123456"]) {
      const row = sideRow(page, n).locator("xpath=..");
      await expect(row).toBeVisible();
      const chars = await visibleChars(nameOf(sideRow(page, n)));
      console.log(`[measure] ${label} ${n}: visible chars ${chars}`);
      expect(chars).toBeGreaterThanOrEqual(path ? 1 : 10);
      const r = await rects(row);
      const all = [...r.items, ...r.others];
      console.log("[rects]", n, JSON.stringify(r));
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlaps(all[i], all[j]), `${n}: ${i}/${j}`).toBe(false);
      for (const it of r.items) {
        expect(it.x + it.w).toBeLessThanOrEqual(r.row.x + r.row.w + 0.5);
        for (const o of r.others) expect(overlaps(it, o)).toBe(false);
      }
      await expect(sideRow(page, n).getByTestId("agent-mark")).toHaveText(/^(Codex|codex)$/);
    }
    await expect(sideRow(page, "cx-gone-0123456").getByTestId("agent-mark")).toHaveText("Codex");
  });
}

test("a claude row is unchanged: no second line, no wrap class, same height", async ({ page }) => {
  await page.goto("/");
  const row = sideRow(page, "careery");
  const btn = await row.evaluate((e) => ({ cls: e.className, h: e.getBoundingClientRect().height }));
  expect(btn.cls).not.toContain("flex-wrap");
  expect(btn.h).toBeLessThan(48);
  await expect(row.getByTestId("side-row-badges")).toHaveCount(0);
  console.log(`[measure] claude row class="${btn.cls}" height=${btn.h}`);
});

test("settings of a codex session: neutral help text, no claude-only wording; a claude session keeps its text", async ({ page }) => {
  await page.goto("/");
  await putSession(page, { name: "cx-s", agent: "codex", capabilities: CODEX_CAPS });
  await page.locator('[data-testid=session-settings-open][data-name="cx-s"]').click();
  let dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-instructions-help")).toHaveText("この session への追加の指示。空なら付けない");
  await expect(dlg.getByTestId("settings-instructions-help")).not.toContainText("--append-system-prompt");
  await expect(dlg.getByTestId("settings-add-dirs-help")).not.toContainText(".claude");
  await expect(dlg.getByTestId("settings-add-dirs-help")).toContainText("空なら付けない");
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
  await page.locator('[data-testid=session-settings-open][data-name="careery"]').click();
  dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-instructions-help")).toContainText("--append-system-prompt");
  await expect(dlg.getByTestId("settings-add-dirs-help")).toContainText("中の .claude の skill・command・agent も使えるようになる");
});

test("the startup-waiting band shows its whole text at 1280 (no truncation)", async ({ page }) => {
  await page.goto("/");
  await withMock(page, (m) => {
    const s = m.centerSessions.find((x) => x.name === "agent-messenger");
    if (s) Object.assign(s, { state: "starting", activity: "needs-input", activityAt: "2026-12-08T10:00:00.000Z" });
    m.centerSessionsChanged("activity", "agent-messenger");
  });
  const band = page.getByTestId("terminal-startup-waiting");
  await expect(band).toContainText("起動の途中で止まっています。下の画面を確認");
  const m = await band.locator("span").last().evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, over: e.scrollWidth > e.clientWidth }));
  console.log(`[measure] band span scroll=${m.sw} client=${m.cw}`);
  expect(m.over).toBe(false);
});

const USAGE = { usedTokens: 84_000, windowTokens: 200_000, percent: 42, updatedAt: "2026-11-03T10:00:00.000Z" };
const COMBOS: [string, Record<string, unknown>][] = [
  ["plain", {}],
  ["sleeping", { sleeping: true }],
  ["sleeping+unusable", { sleeping: true, capabilities: null, lastError: "not installed", state: "error" }],
  ["working+usage", { activity: "working", contextUsage: USAGE }],
  ["waiting-reply", { activity: "needs-input", state: "connected" }],
];
for (const [label, path] of [["240", null], ["160", '{"v":1,"side":160,"middle":420}']] as const) {
  test(`codex rows at side width ${label}: every combination is at most 2 lines, the name keeps >= 10 chars (240), nothing overlaps`, async ({ page }) => {
    if (path) await page.addInitScript((v) => localStorage.setItem("bantou.paneWidths", v), path);
    await page.goto("/");
    const claudeH = (await sideRow(page, "careery").evaluate((e) => e.getBoundingClientRect().height));
    for (const [combo, extra] of COMBOS) {
      const name = `cx-${combo.replace(/\W/g, "")}-abcdef`.slice(0, 20);
      await putSession(page, { name, agent: "codex", capabilities: CODEX_CAPS, ...extra });
      const row = sideRow(page, name).locator("xpath=..");
      await expect(row).toBeVisible();
      const chars = await visibleChars(nameOf(sideRow(page, name)));
      const r = await rects(row);
      const line1 = await sideRow(page, name).locator("[data-testid=side-row-line]").first().evaluate((e) => e.getBoundingClientRect().height, undefined, { timeout: 1500 }).catch(() => -1);
      console.log(`[measure] width=${label} combo=${combo} rowHeight=${r.row.h} line1=${line1} chars=${chars} claudeRow=${claudeH}`);
      console.log("[rects]", combo, JSON.stringify(r), await sideRow(page, name).locator("[data-testid=side-row-line] > *").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width))));
      // 2 lines: the first line is one claude row's content, the second a badge line (~ 24 px)
      expect(r.row.h, combo).toBeLessThanOrEqual(claudeH + 32);
      expect(line1, combo).toBeGreaterThan(0);
      expect(line1, combo).toBeLessThanOrEqual(32);
      if (label === "240") expect(chars, combo).toBeGreaterThanOrEqual(10);
      const all = [...r.items, ...r.others];
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlaps(all[i], all[j]), `${combo}: ${i}/${j}`).toBe(false);
      for (const it of r.items) {
        expect(it.x + it.w).toBeLessThanOrEqual(r.row.x + r.row.w + 0.5);
        expect(it.y + it.h).toBeLessThanOrEqual(r.row.y + r.row.h + 0.5);
      }
    }
  });
}

// Independent of the host's font: a 20-char agent label and 1.3x text, rows stay at 2 lines, "使えない" is whole, nothing leaves the row.
for (const side of [160, 240]) {
  for (const scale of [1, 1.3]) {
    test(`long agent label, side ${side}, text x${scale}: 2 lines, badges never wrap, unusable stays whole`, async ({ page }) => {
      await page.addInitScript((v) => localStorage.setItem("bantou.paneWidths", v), `{"v":1,"side":${side},"middle":420}`);
      await page.goto("/");
      await page.addStyleTag({ content: `html{font-size:${scale * 100}%}` });
      const claudeH = await sideRow(page, "careery").evaluate((e) => e.getBoundingClientRect().height);
      const caps = { ...CODEX_CAPS, label: "ABCDEFGHIJKLMNOPQRST" };
      for (const [combo, extra] of COMBOS) {
        const name = `lb-${combo.replace(/\W/g, "")}`.slice(0, 14);
        await putSession(page, { name, agent: "codex", capabilities: combo.includes("unusable") ? null : caps, ...extra });
        const row = sideRow(page, name).locator("xpath=..");
        await expect(row).toBeVisible();
        const r = await rects(row);
        const m = await sideRow(page, name).evaluate((b) => {
          const line = b.querySelector("[data-testid=side-row-line]") as HTMLElement;
          const bd = b.querySelector("[data-testid=side-row-badges]") as HTMLElement | null;
          const un = b.querySelector("[data-testid=side-unusable]") as HTMLElement | null;
          const lh = parseFloat(getComputedStyle(b).lineHeight) || 20;
          return { line: line.getBoundingClientRect().height, bd: bd?.getBoundingClientRect().height ?? 0, unW: un ? un.scrollWidth - un.clientWidth : 0, unH: un?.getBoundingClientRect().height ?? 0, lh };
        });
        console.log(`[measure] side=${side} x${scale} ${combo} row=${r.row.h} claude=${claudeH} line=${m.line} badges=${m.bd}`);
        expect(m.line, combo).toBeLessThanOrEqual(32 * scale);
        expect(m.bd, combo).toBeLessThanOrEqual(24 * scale);
        expect(m.unW, combo).toBeLessThanOrEqual(0);
        expect(m.unH, combo).toBeLessThanOrEqual(24 * scale);
        expect(r.row.h, combo).toBeLessThanOrEqual(claudeH + 32 * scale);
        for (const it of r.items) {
          expect(it.x + it.w, combo).toBeLessThanOrEqual(r.btn.x + r.btn.w + 0.5);
          expect(it.y + it.h, combo).toBeLessThanOrEqual(r.row.y + r.row.h + 0.5);
        }
        for (const o of r.others) expect(o.x, combo).toBeGreaterThanOrEqual(r.btn.x + r.btn.w - 0.5);
      }
    });
  }
}

test("a codex session's settings show only the frozen-at-conversation-start note, claude keeps the start note", async ({ page }) => {
  await page.goto("/");
  await putSession(page, { name: "cx-n", agent: "codex", capabilities: CODEX_CAPS });
  await page.locator('[data-testid=session-settings-open][data-name="cx-n"]').click();
  let dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-frozen-note")).toBeVisible();
  await expect(dlg.getByTestId("settings-instructions-note")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
  await page.locator('[data-testid=session-settings-open][data-name="careery"]').click();
  dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-instructions-note")).toContainText("保存後に起動する session から効く");
});
