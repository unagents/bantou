import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { defaultSeed } from "./seed";

// The approval screen (docs/design/approval-via-center.md): the center's questions as buttons, one press decides.
// The mock plays the center's ledger (`MockBantou.approvalAsk` …); the real center is not involved.

type Mock = {
  approvalAsk: (a: { id: string; session: string; question: string; options: string[]; operation?: string; target?: Record<string, string> }) => void;
  approvalSet: (id: string, patch: Record<string, unknown>) => void;
  approvalRaceOnce: (id: string, option: string) => void;
  approvalStreamReopen: () => void;
  approvalRevokeRaceOnce: (id: string) => void;
  approvalsUnsupported: boolean;
  clientKindUnsupported: boolean;
  mcpKeyAnswerKind: string | null;
  approvalKeyKind: "desktop" | "mcp";
  approvalCalls: { op: string; id: string; option?: string }[];
  approvals: Record<string, unknown>[];
  mcpKeysMinted: number;
};

/** Run `fn(mock, arg)` in the page. `fn` is serialized: it must not capture anything. */
const withMock = <A, R = void>(page: Page, fn: (m: Mock, a: A) => R, arg: A) =>
  page.evaluate(
    ([src, a]) =>
      new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a),
    [fn.toString(), arg] as [string, A],
  );

const ask = (page: Page, id: string, session: string, question: string, options: string[], target: Record<string, string> = {}) =>
  withMock(page, (m, a) => m.approvalAsk(a), { id, session, question, options, operation: "merge", target });

const header = (page: Page) => page.getByTestId("open-approvals");
const item = (page: Page, id: string) => page.locator(`[data-testid=approval-item][data-id="${id}"]`);
const openDialog = async (page: Page) => {
  await header(page).click();
  await expect(page.getByTestId("approval-dialog")).toBeVisible();
};
const calls = (page: Page) => withMock(page, (m) => m.approvalCalls, undefined);

test("the header shows the number of waiting questions without the screen being open, and it follows the stream", async ({ page }) => {
  await page.goto("/");
  await expect(header(page)).toHaveAttribute("data-count", "0");
  await ask(page, "a1", "master-cap", "main へ merge してよいか", ["する", "しない"]);
  await expect(header(page)).toHaveAttribute("data-count", "1");
  await expect(header(page)).toContainText("承認待ち 1");
  await ask(page, "a2", "careery", "公開してよいか", ["公開する"]);
  await expect(header(page)).toHaveAttribute("data-count", "2");
  // another desktop decided one: the count goes down with no press here
  await withMock(page, (m) => m.approvalSet("a1", { status: "rejected", resolvedAt: new Date().toISOString(), resolvedBy: { kind: "desktop", id: "other" } }), undefined);
  await expect(header(page)).toHaveAttribute("data-count", "1");
});

test("a waiting question shows the center's text as it is; one press on an option decides, and the buttons turn into the result", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "develop へ merge してよいか\n（2 行目）", ["する", "しない（保留）"], { repo: "unagents/bantou", branch: "feat/x", commit: "abc1234" });
  await openDialog(page);
  const a1 = item(page, "a1");
  await expect(a1.getByTestId("approval-session")).toHaveText("master-cap");
  await expect(a1.getByTestId("approval-question")).toHaveText("develop へ merge してよいか\n（2 行目）");
  await expect(a1.getByTestId("approval-operation")).toHaveText("merge");
  await expect(a1.getByTestId("approval-target")).toContainText("unagents/bantou");
  await expect(a1.getByTestId("approval-target")).toContainText("abc1234");
  await expect(a1.getByTestId("approval-option")).toHaveText(["する", "しない（保留）"]);
  await expect(a1.getByTestId("approval-reject")).toBeVisible();

  await a1.locator('[data-testid=approval-option][data-option="する"]').click();
  await expect(a1.getByTestId("approval-buttons")).toHaveCount(0);
  await expect(a1.getByTestId("approval-chosen")).toHaveText("する");
  await expect(a1.getByTestId("approval-result")).toContainText("desktop mock-desktop");
  expect(await calls(page)).toEqual([{ op: "ResolveApproval", id: "a1", option: "する" }]);
  await expect(header(page)).toHaveAttribute("data-count", "0");
  // no confirmation step came in between
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("reject is one press too", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "公開してよいか", ["公開する"]);
  await openDialog(page);
  await item(page, "a1").getByTestId("approval-reject").click();
  await expect(item(page, "a1").getByTestId("approval-status")).toHaveText("却下");
  expect(await calls(page)).toEqual([{ op: "RejectApproval", id: "a1" }]);
});

test("a question another desktop decided first turns into its result, not into an error", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "merge してよいか", ["する", "しない"]);
  await openDialog(page);
  await withMock(page, (m) => m.approvalRaceOnce("a1", "しない"), undefined);
  await item(page, "a1").locator('[data-testid=approval-option][data-option="する"]').click();
  await expect(item(page, "a1").getByTestId("approval-chosen")).toHaveText("しない");
  await expect(item(page, "a1").getByTestId("approval-result")).toContainText("other-desktop");
  await expect(page.getByTestId("approval-error")).toHaveCount(0);
});

test("history: who asked, what was chosen, when, by which client, and the cap's ack; refused and unacknowledged entries stay in view", async ({ page }) => {
  await page.goto("/");
  await ask(page, "h1", "master-cap", "merge してよいか", ["する", "しない"]);
  await ask(page, "h2", "careery", "公開してよいか", ["公開する"]);
  await ask(page, "h3", "stroke-board", "権限を変えてよいか", ["変える"]);
  const by = { kind: "desktop", id: "mock-desktop" };
  const at = "2026-12-01T10:00:00.000Z";
  await withMock(page, (m, a) => m.approvalSet("h1", { status: "acted", option: "する", resolvedAt: a.at, resolvedBy: a.by, ackedAt: a.at }), { at, by });
  await withMock(page, (m, a) => m.approvalSet("h2", { status: "declined", option: "公開する", resolvedAt: a.at, resolvedBy: a.by, ackedAt: a.at, declineReason: "mismatch" }), { at, by });
  await withMock(page, (m, a) => m.approvalSet("h3", { status: "approved", option: "変える", resolvedAt: a.at, resolvedBy: a.by }), { at, by });
  await expect(header(page)).toContainText("要確認 2");
  await openDialog(page);
  await expect(page.getByTestId("approval-none")).toBeVisible();

  const h1 = item(page, "h1");
  await expect(h1.getByTestId("approval-status")).toHaveText("着手済み");
  await expect(h1.getByTestId("approval-chosen")).toHaveText("する");
  await expect(h1.getByTestId("approval-ack")).toContainText("着手した");
  const h2 = item(page, "h2");
  await expect(h2.getByTestId("approval-ack")).toContainText("拒んだ");
  await expect(h2.getByTestId("approval-ack")).toContainText("mismatch");
  const h3 = item(page, "h3");
  await expect(h3.getByTestId("approval-unacked")).toBeVisible();
  // a revoke button: on a resolved entry that the cap has not refused / that is not revoked already
  await expect(h2.getByTestId("approval-revoke")).toHaveCount(0);
  await h3.getByTestId("approval-revoke").click();
  await expect(h3.getByTestId("approval-status")).toHaveText("取り消し済み");
  await expect(h3.getByTestId("approval-revoke")).toHaveCount(0);
  expect(await calls(page)).toEqual([{ op: "RevokeApproval", id: "h3" }]);
  await expect(header(page)).toContainText("要確認 1");
});

test("an older center that does not say the key's kind: the press is refused with FORBIDDEN, which turns the buttons into a read-only view, not an error", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "merge してよいか", ["する", "しない"]);
  // no `clientKind` to read first: the buttons are shown, and only the center's FORBIDDEN on a press tells
  await withMock(page, (m) => { m.clientKindUnsupported = true; m.approvalKeyKind = "mcp"; }, undefined);
  await openDialog(page);
  await expect(page.getByTestId("approval-readonly-banner")).toHaveCount(0);
  await item(page, "a1").locator('[data-testid=approval-option][data-option="する"]').click();
  await expect(page.getByTestId("approval-readonly-banner")).toBeVisible();
  await expect(item(page, "a1").getByTestId("approval-buttons")).toHaveCount(0);
  await expect(item(page, "a1").getByTestId("approval-readonly")).toBeVisible();
  await expect(item(page, "a1").getByTestId("approval-question")).toHaveText("merge してよいか");
  await expect(page.getByTestId("approval-error")).toHaveCount(0);
});

test("after the stream drops and reopens the ledger is read again (nothing is replayed)", async ({ page }) => {
  await page.goto("/");
  await expect(header(page)).toHaveAttribute("data-count", "0");
  // a question put while the stream is down: it is in the ledger but no event reached the screen
  await withMock(page, (m) => {
    m.approvals.push({ id: "z1", session: "master-cap", question: "q", options: ["ok"], operation: "merge", target: {}, digest: "d", status: "asked", askedAt: new Date().toISOString(), option: null, resolvedBy: null, resolvedAt: null, revokedBy: null, revokedAt: null, withdrawnAt: null, ackedAt: null, declineReason: null });
  }, undefined);
  await expect(header(page)).toHaveAttribute("data-count", "0");
  await withMock(page, (m) => m.approvalStreamReopen(), undefined);
  await expect(header(page)).toHaveAttribute("data-count", "1", { timeout: 15_000 });
});

const resolvedEntry = { status: "approved", option: "する", resolvedAt: "2026-12-01T10:00:00.000Z", resolvedBy: { kind: "desktop", id: "mock-desktop" } };
const toasts = (page: Page) => page.getByText(/承認の依頼が(確定|却下|取り消)/);
// the toast's title only (the aria-live region repeats the text, which would match twice)
const toastTitle = (page: Page, text: string) => page.locator('[data-slot="title"]', { hasText: text });

test("with two rows the press sends the id and the option of the row that was pressed", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "一つ目", ["する", "しない"]);
  await ask(page, "a2", "careery", "二つ目", ["公開する", "保留"]);
  await openDialog(page);
  await item(page, "a2").locator('[data-testid=approval-option][data-option="保留"]').click();
  await expect(item(page, "a2").getByTestId("approval-chosen")).toHaveText("保留");
  expect(await calls(page)).toEqual([{ op: "ResolveApproval", id: "a2", option: "保留" }]);
  await expect(item(page, "a1").getByTestId("approval-buttons")).toBeVisible();
});

test("Enter right after the dialog opens does not decide anything (the focus is on Close: the dialog closes, no mutation is sent)", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "merge してよいか", ["する", "しない"]);
  await openDialog(page);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(await calls(page)).toEqual([]);
  // whatever the Enter did to the dialog, the question is still waiting
  await expect(header(page)).toHaveAttribute("data-count", "1");
});

test("a question with HTML in it is shown as text", async ({ page }) => {
  await page.goto("/");
  const q = '<img src=x onerror="window.__xss=1"> <b>太字</b> & <script>1</script>';
  await ask(page, "a1", "master-cap", q, ["<i>する</i>"]);
  await openDialog(page);
  await expect(item(page, "a1").getByTestId("approval-question")).toHaveText(q);
  await expect(item(page, "a1").locator("img, b, script, i")).toHaveCount(0);
  await expect(item(page, "a1").getByTestId("approval-option")).toHaveText(["<i>する</i>"]);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test("history rows keep their places while the dialog is open (an ack or a revoke arriving does not move one)", async ({ page }) => {
  await page.goto("/");
  for (const [id, minute] of [["h1", "00"], ["h2", "10"], ["h3", "20"]] as const) {
    await withMock(page, (m, a) => m.approvals.push({ id: a.id, session: `s-${a.id}`, question: "q", options: ["する"], operation: "merge", target: {}, digest: "d", status: "approved", askedAt: `2026-12-01T10:${a.minute}:00.000Z`, option: "する", resolvedBy: null, resolvedAt: null, revokedBy: null, revokedAt: null, withdrawnAt: null, ackedAt: null, declineReason: null, sessionGoneAt: null }), { id, minute });
  }
  await withMock(page, (m) => m.approvalStreamReopen(), undefined);
  await openDialog(page);
  const order = () => page.getByTestId("approval-history").getByTestId("approval-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
  await expect.poll(order).toEqual(["h3", "h2", "h1"]);
  // the oldest gets its ack last: it must not jump to the top
  await withMock(page, (m) => m.approvalSet("h1", { status: "acted", ackedAt: new Date().toISOString() }), undefined);
  await expect(item(page, "h1").getByTestId("approval-status")).toHaveText("着手済み");
  expect(await order()).toEqual(["h3", "h2", "h1"]);
});

test("a double click on an option sends one mutation", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "merge してよいか", ["する", "しない"]);
  await openDialog(page);
  await item(page, "a1").locator('[data-testid=approval-option][data-option="する"]').dblclick();
  await expect(item(page, "a1").getByTestId("approval-chosen")).toHaveText("する");
  expect(await calls(page)).toEqual([{ op: "ResolveApproval", id: "a1", option: "する" }]);
});

test("another client's decision raises a toast; this screen's own press does not", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "一つ目", ["する"]);
  await ask(page, "a2", "careery", "二つ目", ["する"]);
  await openDialog(page);
  await item(page, "a1").locator('[data-testid=approval-option]').click();
  await expect(item(page, "a1").getByTestId("approval-chosen")).toHaveText("する");
  await page.waitForTimeout(500);
  await expect(toasts(page)).toHaveCount(0);
  // someone else decides the other one, and later revokes the one pressed here (own is forgotten once the answer came)
  await withMock(page, (m, a) => m.approvalSet("a2", a), { status: "rejected", resolvedAt: new Date().toISOString(), resolvedBy: { kind: "desktop", id: "other" } });
  await expect(toastTitle(page, "承認の依頼が却下された（careery）")).toBeVisible();
  await withMock(page, (m) => m.approvalSet("a1", { status: "revoked", revokedAt: new Date().toISOString(), revokedBy: { kind: "desktop", id: "other" } }), undefined);
  await expect(toastTitle(page, "承認の依頼が取り消された（master-cap）")).toBeVisible();
});

test("a revoke that lost to another client's revoke shows the result, not an error; the waiting list has no revoke button", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "merge してよいか", ["する"]);
  await openDialog(page);
  await item(page, "a1").locator("[data-testid=approval-option]").click();
  await expect(item(page, "a1").getByTestId("approval-chosen")).toHaveText("する");
  // the row decided in the waiting list stays in place without a revoke button
  await expect(item(page, "a1").getByTestId("approval-revoke")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openDialog(page);
  await withMock(page, (m) => m.approvalRevokeRaceOnce("a1"), undefined);
  await item(page, "a1").getByTestId("approval-revoke").click();
  await expect(item(page, "a1").getByTestId("approval-status")).toHaveText("取り消し済み");
  await expect(page.getByTestId("approval-error")).toHaveCount(0);
});

test("an entry of a deleted session is not counted or highlighted, says so, and has no revoke button; it is not in the waiting list", async ({ page }) => {
  await page.goto("/");
  await ask(page, "g1", "gone-session", "merge してよいか", ["する"]);
  await ask(page, "g2", "gone-session", "別の問い", ["する"]);
  await ask(page, "k1", "alive-session", "生きている session の問い", ["する"]);
  await withMock(page, (m, a) => m.approvalSet("k1", a), { ...resolvedEntry, ackedAt: "2026-12-01T10:00:00.000Z" });
  await withMock(page, (m, a) => m.approvalSet("g1", a), { ...resolvedEntry });
  await expect(header(page)).toContainText("要確認 1");
  await withMock(page, (m) => {
    m.approvalSet("g1", { sessionGoneAt: new Date().toISOString() });
    m.approvalSet("g2", { status: "withdrawn", withdrawnAt: new Date().toISOString(), sessionGoneAt: new Date().toISOString() });
  }, undefined);
  await expect(header(page)).toHaveAttribute("data-count", "0");
  await expect(header(page)).not.toContainText("要確認");
  await openDialog(page);
  await expect(page.getByTestId("approval-none")).toBeVisible();
  const g1 = item(page, "g1");
  await expect(g1.getByTestId("approval-session-gone")).toContainText("session は削除済み");
  await expect(g1.getByTestId("approval-revoke")).toHaveCount(0);
  // the others in the history do have it (the absence above is not a button that is never shown)
  await expect(item(page, "k1").getByTestId("approval-revoke")).toHaveCount(1);
  await expect(g1.getByTestId("approval-unacked")).toHaveCount(0);
  await expect(page.getByTestId("approval-pending").getByTestId("approval-item")).toHaveCount(0);
});

test("a refused entry stops being counted when the same session asks its next question", async ({ page }) => {
  await page.goto("/");
  await ask(page, "d1", "careery", "公開してよいか", ["公開する"]);
  await withMock(page, (m, a) => m.approvalSet("d1", a), { status: "declined", option: "公開する", ackedAt: "2026-12-01T10:00:00.000Z", declineReason: "mismatch" });
  await expect(header(page)).toContainText("要確認 1");
  await ask(page, "d2", "careery", "次の問い", ["公開する"]);
  await expect(header(page)).not.toContainText("要確認");
  await openDialog(page);
  await expect(item(page, "d1").getByTestId("approval-ack")).toContainText("拒んだ");
});

test("the key's kind comes from the center: an mcp key shows the read-only view without a press", async ({ page }) => {
  await page.goto("/");
  await ask(page, "a1", "master-cap", "merge してよいか", ["する"]);
  await withMock(page, (m) => { m.approvalKeyKind = "mcp"; }, undefined);
  await withMock(page, (m) => m.approvalStreamReopen(), undefined);
  await openDialog(page);
  await expect(page.getByTestId("approval-readonly-banner")).toBeVisible({ timeout: 15_000 });
  await expect(item(page, "a1").getByTestId("approval-buttons")).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
});

test("a center without the approval ledger: one clear message, not the validation error", async ({ page }) => {
  await page.goto("/");
  await withMock(page, (m) => { m.approvalsUnsupported = true; m.clientKindUnsupported = true; }, undefined);
  await openDialog(page);
  await expect(page.getByTestId("approval-load-error")).toContainText("承認の台帳を持たない版");
  await expect(page.getByTestId("approval-load-error")).not.toContainText("Cannot query field");
});

// The center token and the MCP snippet are on the center view's "この PC の center" tab.
const openLocal = async (page: Page) => {
  await page.getByTestId("open-center").click();
  await page.getByRole("tab", { name: "この PC の center" }).click();
};

test.describe("the MCP connection snippet", () => {
  test.use({ seed: { ...defaultSeed, center: { enabled: true, bind: "127.0.0.1" } } });

  test("is made only when asked, carries a key of its own (not the token), and the desktop snippet is as before", async ({ page }) => {
    await page.goto("/");
    await openLocal(page);
    const token = await page.getByTestId("center-token").inputValue();
    // the desktop snippet: the token, as before
    await expect(page.getByTestId("center-snippet")).toContainText(token);
    // the MCP one: nothing is minted until the button is pressed
    await expect(page.getByTestId("center-mcp-snippet")).toHaveCount(0);
    expect(await withMock(page, (m) => m.mcpKeysMinted, undefined)).toBe(0);
    await page.getByTestId("center-mcp-snippet-make").click();
    await expect(page.getByTestId("center-mcp-snippet")).toContainText("mock-mcp-key-");
    await expect(page.getByTestId("center-mcp-snippet")).not.toContainText(token);
    await expect(page.getByTestId("center-mcp-snippet")).toContainText("http://127.0.0.1:7910/mcp");
    await expect(page.getByTestId("center-snippet")).toContainText(token);
    expect(await withMock(page, (m) => m.mcpKeysMinted, undefined)).toBe(1);
    // closed and opened again: the key is kept, no second one
    await page.keyboard.press("Escape");
    await openLocal(page);
    await expect(page.getByTestId("center-mcp-snippet")).toContainText("mock-mcp-key-");
    expect(await withMock(page, (m) => m.mcpKeysMinted, undefined)).toBe(1);
  });

  test("a changed IP gives the same key in the new URL, not a new key", async ({ page }) => {
    await page.goto("/");
    await openLocal(page);
    await page.getByTestId("center-mcp-snippet-make").click();
    await expect(page.getByTestId("center-mcp-snippet")).toContainText("mock-mcp-key-");
    expect(await withMock(page, (m) => m.mcpKeysMinted, undefined)).toBe(1);
    // another IP: the same key in the new URL, no new key
    await page.getByTestId("center-bind").click();
    await page.getByRole("option").nth(1).click();
    await expect(page.getByTestId("center-mcp-snippet")).toContainText("mock-mcp-key-");
    expect(await withMock(page, (m) => m.mcpKeysMinted, undefined)).toBe(1);
  });

  test("an answer that does not say kind mcp (an old center) gives an error and no snippet", async ({ page }) => {
    await page.goto("/");
    await withMock(page, (m) => { m.mcpKeyAnswerKind = null; }, undefined);
    await openLocal(page);
    await page.getByTestId("center-mcp-snippet-make").click();
    await expect(page.getByTestId("center-mcp-snippet-error")).toContainText("版が古い");
    await expect(page.getByTestId("center-mcp-snippet")).toHaveCount(0);
    expect(await withMock(page, (m) => m.mcpKeysMinted, undefined)).toBe(0);
  });
});

test("the MCP snippet button is disabled while the center is not running", async ({ page }) => {
  await page.goto("/");
  // this PC's center turned on and saved in 接続; it has not started running yet
  await withMock(page, (m) => { m.centerNotStarted = true; }, undefined);
  await page.getByTestId("open-settings").click();
  await page.getByTestId("center-enabled").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await openLocal(page);
  await expect(page.getByTestId("center-mcp-snippet-make")).toBeDisabled();
  await expect(page.getByTestId("center-mcp-snippet-unavailable")).toBeVisible();
});
