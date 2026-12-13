import { test, expect } from "./fixtures";

// Phone width: the session list's rows are large enough to read and press (row >= 72px, name >= 18px, the press
// target >= 44px), and a long name stays inside its row. Measured at 390x844; the counts are logged for the record.
test.use({ viewport: { width: 390, height: 844 } });

test("phone list: rows are large, a long name stays in its row", async ({ page, stack }) => {
  const names = Array.from({ length: 20 }, (_, i) => `session-${String(i).padStart(2, "0")}`);
  names[0] = "a-very-long-session-name-that-does-not-fit-in-one-phone-row-at-all";
  stack.setSessions(names);
  await page.goto("/");
  await expect(page.getByTestId("side-row")).toHaveCount(names.length);

  const m = await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="side-row"]')];
    const list = document.querySelector<HTMLElement>('[data-testid="session-list-page"]')!.getBoundingClientRect();
    const r0 = rows[0]!.getBoundingClientRect();
    const name = rows[0]!.querySelector<HTMLElement>('[data-testid="side-row-name"]')!;
    const nr = name.getBoundingClientRect();
    const link = rows[0]!.querySelector<HTMLElement>('[data-testid="side-link"]')!.getBoundingClientRect();
    const visible = rows.filter((r) => r.getBoundingClientRect().bottom <= list.bottom + 0.5).length;
    const listTop = rows[0]!.getBoundingClientRect().top;
    return {
      rowHeight: r0.height,
      linkHeight: link.height,
      nameFont: parseFloat(getComputedStyle(name).fontSize),
      nameRight: nr.right,
      rowRight: r0.right,
      visible,
      // The rows that fit, from the row's height and the list's height (no fixed count).
      fit: Math.floor((list.bottom - listTop + 0.5) / r0.height),
      addHeight: document.querySelector('[data-testid="open-add-session"]')!.getBoundingClientRect().height,
    };
  });
  console.log(`phone list 390x844: ${JSON.stringify(m)}`);
  expect(m.rowHeight).toBeGreaterThanOrEqual(72);
  expect(m.linkHeight).toBeGreaterThanOrEqual(44);
  expect(m.nameFont).toBeGreaterThanOrEqual(18);
  expect(m.addHeight).toBeGreaterThanOrEqual(44);
  expect(m.nameRight).toBeLessThanOrEqual(m.rowRight + 0.5);
  expect(m.visible).toBeLessThanOrEqual(m.fit);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

// A row with every mark: long name, instructions, keychain, needs-input, progress, agent, context %. The state and
// progress marks are as large as the other marks (>= 20px), and nothing sticks out of the row or the screen.
test("phone list: a row with every mark keeps the marks large and inside the row", async ({ page, stack }) => {
  const usage = { usedTokens: 40, windowTokens: 100, percent: 40, updatedAt: "2026-11-03T10:00:00.000Z" };
  const full = "a-very-long-session-name-with-every-mark-on-its-phone-row";
  stack.center.tools.set("session_list", [
    { name: "plain", state: "connected" },
    {
      name: full,
      state: "connected",
      instructions: true,
      auth: "keychain_locked",
      activity: "needs-input",
      background: { subagents: 1, tasks: 2 },
      agent: "codex",
      capabilities: { label: "Codex", remoteUrl: false, backgroundCount: true, outputStyle: false, instructions: "editable" },
      contextUsage: usage,
    },
  ]);
  await page.goto("/");
  const row = page.locator(`[data-testid="side-row"][data-name="${full}"]`);
  for (const id of ["session-instructions-mark", "side-auth", "session-activity", "session-progress", "agent-mark", "context-usage"]) {
    await expect(row.getByTestId(id)).toHaveCount(1);
  }
  const m = await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const box = (id: string) => {
      const e = el.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      // Layout size (offset*), not the box: the progress mark spins and a turned box is wider.
      const icon = (id === "session-activity" || id === "session-progress" ? e.firstElementChild! : e) as HTMLElement;
      return { w: icon.offsetWidth, h: icon.offsetHeight };
    };
    const out = [...el.querySelectorAll<HTMLElement>("*")].filter((e) => {
      const b = e.getBoundingClientRect();
      return b.width > 0 && (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.top < r.top - 0.5 || b.bottom > r.bottom + 0.5);
    }).length;
    const plain = document.querySelector<HTMLElement>('[data-testid="side-row"][data-name="plain"]')!.getBoundingClientRect().height;
    return {
      rowHeight: r.height,
      plainHeight: plain,
      activity: box("session-activity"),
      progress: box("session-progress"),
      instructions: box("session-instructions-mark"),
      auth: box("side-auth"),
      out,
    };
  });
  console.log(`phone list full row 390x844: ${JSON.stringify(m)}`);
  expect(m.activity.w).toBeGreaterThanOrEqual(20);
  expect(m.activity.h).toBeGreaterThanOrEqual(20);
  expect(m.progress.w).toBeGreaterThanOrEqual(20);
  expect(m.progress.h).toBeGreaterThanOrEqual(20);
  expect(m.out).toBe(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
