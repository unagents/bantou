import { join } from "node:path";

import type { Page } from "@playwright/test";

import { test, expect } from "./fixtures";
import type { Stack } from "./stack";

// The request detail that a row of the Changes tab opens, at phone width (390x844): over the whole screen, and back to the Changes
// tab when it closes. It goes through the web backend (the guard and the GraphQL relay) to the fake center, whose documents
// and answers are checked against the center's real schema. REQUEST_SHOTS=<dir> saves the screens.

test.use({ viewport: { width: 390, height: 844 } });

const shot = async (page: Page, name: string) => {
  // wait out the modal's fade so the picture shows it settled
  if (process.env.REQUEST_SHOTS) await page.waitForTimeout(700);
  if (process.env.REQUEST_SHOTS) await page.screenshot({ path: join(process.env.REQUEST_SHOTS, `web-390x844-${name}.png`) });
};

function seed(stack: Stack, details: Record<string, Record<string, unknown>>, rows: { name: string; id: string; title: string; status: string }[], extra: { contents?: Record<string, unknown>; deleteErrors?: Record<string, unknown> } = {}) {
  stack.setSessions(["alpha"]);
  stack.center.tools.set("session_changes", rows.map((r) => ({ name: r.name, requirementId: r.id, title: r.title, status: r.status })));
  stack.center.tools.set("request_details", details as never);
  stack.center.tools.set("request_contents", (extra.contents ?? {}) as never);
  stack.center.tools.set("request_delete_errors", (extra.deleteErrors ?? {}) as never);
}

const row = { name: "add-login", id: "r1", title: "ログインを足す", status: "plan" };
const fullDetail = {
  title: "ログインを足す",
  lane: "plan",
  change: "add-login",
  body: "# 見出し\n\n本文の段落。\n\n<b>raw</b> ![図の説明](http://example.test/a.png) [リンク](http://example.test/)",
  artifacts: [
    { name: "proposal", status: "done", present: true, approval: { approved: true, approvedAt: "2026-12-01" } },
    { name: "specs", capability: "login", status: "done", present: true },
    { name: "design", status: "ready", present: false },
  ],
  missingSources: [{ item: "history", kind: "no_source", reason: "no_source", detail: "履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、openspec-mcp にも履歴がありません）" }],
  deletable: false,
};

async function openRow(page: Page, index = 0) {
  await page.goto("/s/alpha");
  await page.getByTestId("phone-tab-changes").click();
  await expect(page.getByTestId("phone-pane-changes").getByTestId("changes-item")).not.toHaveCount(0);
  await page.getByTestId("changes-item-open").nth(index).click();
}

// the modal animates in, so wait until its box has settled on the whole screen
const fillsScreen = async (page: Page) => {
  const vp = page.viewportSize()!;
  await expect
    .poll(async () => {
      const box = (await page.getByRole("dialog").first().boundingBox())!;
      return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
    })
    .toEqual({ x: 0, y: 0, w: vp.width, h: vp.height });
};
const noSideScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test("a row of the Changes tab opens the detail over the whole screen; closing returns to the Changes tab", async ({ page, stack }) => {
  seed(stack, { r1: fullDetail }, [row, { name: "other", id: "r2", title: "別の依頼", status: "todo" }]);
  await page.goto("/s/alpha");
  await page.getByTestId("phone-tab-changes").click();
  await expect(page.getByTestId("phone-pane-changes").getByTestId("changes-item")).toHaveCount(2);
  await shot(page, "list");
  await page.getByTestId("changes-item-open").first().click();
  await expect(page.getByTestId("request-detail")).toBeVisible();
  await expect(page.getByTestId("lane-badge")).toHaveText("plan");
  await fillsScreen(page);
  await noSideScroll(page);
  expect(stack.requestLog).toEqual(["read r1"]);
  await shot(page, "detail");
  await page.getByTestId("request-detail-close").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("phone-tab-changes")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("phone-pane-changes").getByTestId("changes-item")).toHaveCount(2);
});

test("the detail shows the fields, the body as Markdown without raw HTML, images or links, and the artifacts in order", async ({ page, stack }) => {
  seed(stack, { r1: fullDetail }, [row]);
  await openRow(page);
  // frontmatter-less request: project and kind —, protocol 未設定, tags —
  await expect(page.getByTestId("managed-project")).toHaveText("—");
  await expect(page.getByTestId("managed-kind")).toHaveText("—");
  await expect(page.getByTestId("managed-protocol")).toHaveText("未設定");
  await expect(page.getByTestId("managed-tags")).toHaveText("—");
  // an ISO 8601 string is read as a time
  await expect(page.getByTestId("managed-updated")).toHaveText(/^2026-12-0[12] \d\d:\d\d$/);
  const md = page.getByTestId("request-body").getByTestId("markdown");
  await expect(md).toContainText("本文の段落。");
  await expect(md).toContainText("<b>raw</b>");
  await expect(md.locator("b, img, a, script")).toHaveCount(0);
  await expect(page.getByTestId("artifact-status-word")).toHaveText(["done", "done", "ready"]);
  await expect(page.getByTestId("artifact-step")).toHaveCount(2);
  await expect(page.getByTestId("artifact-step-approval")).toHaveText("承認済み（承認日 2026-12-01）");
  await expect(page.getByTestId("artifacts-empty")).toContainText("design はまだありません（状態: ready）");
  await expect(page.getByTestId("steps-empty")).toContainText("protocol の手順を読む元がありません");
  await expect(page.getByTestId("history-empty")).toHaveText("履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、openspec-mcp にも履歴がありません）");
  await expect(page.getByTestId("unsupported")).toHaveText("承認・修正の指示・質問への回答: この画面では未対応です");
  await expect(page.getByTestId("delete-request")).toHaveCount(0);
  await noSideScroll(page);
});

test("a body that cannot be read is told as such, not shown empty", async ({ page, stack }) => {
  seed(stack, { r1: { ...fullDetail, body: null, missingSources: [{ item: "body", service: "open_spec", kind: "unavailable", reason: "unavailable", detail: "connection refused" }] } }, [row]);
  await openRow(page);
  await expect(page.getByTestId("body-unreadable")).toHaveText("openspec-mcp に届かないため、本文を読めません");
  for (const id of ["managed-project", "managed-kind", "managed-protocol", "managed-tags"]) await expect(page.getByTestId(id)).toHaveText("読めません");
  await expect(page.getByTestId("missing-sources")).toContainText("読み出せていない情報があります");
  await shot(page, "detail-unreadable");
});

test("the preview reads the content each time it opens, in front of the detail; a failure shows its cause", async ({ page, stack }) => {
  seed(stack, { r1: fullDetail }, [row], { contents: { "r1/proposal": "# Proposal\n\nログインを足す。", "r1/specs:login": { error: "openspec-mcp が答えない" } } });
  await openRow(page);
  await page.getByTestId("artifact-step-open").first().click();
  await expect(page.getByTestId("artifact-preview").getByRole("heading", { name: "Proposal" })).toBeVisible();
  expect(stack.requestLog).toEqual(["read r1", "artifact r1/proposal"]);
  await noSideScroll(page);
  await shot(page, "preview");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("artifact-preview")).toHaveCount(0);
  await expect(page.getByTestId("request-detail")).toBeVisible();
  await page.getByTestId("artifact-card").first().click();
  await expect(page.getByTestId("artifact-preview")).toContainText("ログインを足す。");
  expect(stack.requestLog.filter((l) => l === "artifact r1/proposal")).toHaveLength(2);
  await page.keyboard.press("Escape");
  await page.getByTestId("artifact-step-open").nth(1).click();
  await expect(page.getByTestId("artifact-preview-failed")).toContainText("openspec-mcp が答えない");
});

test("reloading reads the detail again and shows the new lane; it is not read by itself", async ({ page, stack }) => {
  seed(stack, { r1: { ...fullDetail, lane: "todo", deletable: true } }, [{ ...row, status: "todo" }]);
  await openRow(page);
  await expect(page.getByTestId("lane-badge")).toHaveText("todo");
  seed(stack, { r1: { ...fullDetail, lane: "doing", deletable: false } }, [{ ...row, status: "todo" }]);
  await page.getByTestId("reload").click();
  await expect(page.getByTestId("lane-badge")).toHaveText("doing");
  expect(stack.requestLog.filter((l) => l === "read r1")).toHaveLength(2);
});

test.describe("deleting", () => {
  const todo = { ...fullDetail, lane: "todo", deletable: true, change: "add-login" };

  test("the button shows for a todo; the confirmation names the title and the change; cancelling sends nothing; confirming sends it through the relay, closes the detail and reads the list again", async ({ page, stack }) => {
    seed(stack, { r1: todo, r2: { ...todo, title: "残る依頼", change: "keep" } }, [{ ...row, status: "todo" }, { name: "keep", id: "r2", title: "残る依頼", status: "todo" }]);
    await openRow(page);
    await page.getByTestId("delete-request").click();
    await expect(page.getByTestId("delete-title")).toContainText("ログインを足す");
    await expect(page.getByTestId("delete-warning")).toHaveText("この操作は元に戻せません。");
    await expect(page.getByTestId("delete-change")).toHaveText("change『add-login』も一緒に消えます。");
    await shot(page, "delete-confirm");
    await page.getByTestId("delete-cancel").click();
    await expect(page.getByTestId("delete-modal")).toHaveCount(0);
    expect(stack.mutations.filter((m) => m.name === "deleteSessionRequest")).toEqual([]);
    const reads = stack.sessionChangesReads.length;
    await page.getByTestId("delete-request").click();
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(stack.mutations.filter((m) => m.name === "deleteSessionRequest")).toEqual([{ name: "deleteSessionRequest", variables: { session: "alpha", id: "r1" } }]);
    // read again at once (not after the 15 s refresh), and the row is gone
    await expect.poll(() => stack.sessionChangesReads.length).toBeGreaterThan(reads);
    await expect(page.getByTestId("phone-pane-changes").getByTestId("changes-item")).toHaveCount(1);
    await expect(page.getByTestId("changes-item-title")).toHaveText("残る依頼");
    await expect(page.getByTestId("phone-tab-changes")).toHaveAttribute("aria-selected", "true");
  });

  test("a refused deletion keeps the detail open with the reason, and is not sent again", async ({ page, stack }) => {
    seed(stack, { r1: todo }, [{ ...row, status: "todo" }], { deleteErrors: { r1: { message: "x", code: "BAD_USER_INPUT", reason: "change_shared" } } });
    await openRow(page);
    await page.getByTestId("delete-request").click();
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByTestId("delete-reason")).toHaveText("同じ change に別の依頼が紐づいており、一緒に消えてしまうため削除しませんでした。");
    await expect(page.getByTestId("request-detail")).toBeVisible();
    expect(stack.requestLog.filter((l) => l.startsWith("delete"))).toEqual(["delete r1"]);
    await shot(page, "delete-failed");
  });

  test("an unknown outcome says it is not sent again and reads the detail again", async ({ page, stack }) => {
    seed(stack, { r1: todo }, [{ ...row, status: "todo" }], { deleteErrors: { r1: { message: "x", code: "OUTCOME_UNKNOWN", reason: "outcome_unknown" } } });
    await openRow(page);
    await page.getByTestId("delete-request").click();
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByTestId("delete-reason")).toContainText("消えたか分かりません。自動では送り直しません。");
    await expect.poll(() => stack.requestLog.filter((l) => l === "read r1").length).toBe(2);
    expect(stack.requestLog.filter((l) => l.startsWith("delete"))).toEqual(["delete r1"]);
  });
});

test("a request that is gone says it was not found", async ({ page, stack }) => {
  seed(stack, {}, [row]);
  await openRow(page);
  await expect(page.getByTestId("request-detail-error")).toContainText("この依頼は見つかりません");
});

test("a row without a request id (an older center) says the center has no detail and opens nothing", async ({ page, stack }) => {
  seed(stack, {}, [row]);
  stack.center.tools.set("session_changes", [{ name: "add-login", title: "ログインを足す", status: "plan" }]);
  await openRow(page);
  await expect(page.getByTestId("changes-detail-unsupported")).toHaveText("この center は詳細に未対応です");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
