// Notices of claude's system messages: permission_check_status (checking/done x3) draws no row; 3 unknown notices are one line "通知 3 件" that opens to its content.
import { expect, test } from "./fixtures";
import { CONV, noSideScroll, putConversationSession } from "./conversation-session.shared";

test.use({ viewport: { width: 390, height: 844 } });

test("permission_check_status pairs draw no row; unknown notices fold into one line", async ({ page, stack }) => {
  putConversationSession(stack);
  const at = Date.now();
  const log = stack.conversations[CONV]!;
  let seq = 10;
  for (let i = 0; i < 3; i++) {
    for (const text of ["checking", "done"]) log.push({ kind: "notice", seq: seq++, at, data: { level: "info", code: "system:permission_check_status", text } });
  }
  for (const n of ["alpha_new", "beta_new", "gamma_new"]) log.push({ kind: "notice", seq: seq++, at, data: { level: "info", code: `system:${n}`, text: `${n}: {"x":1}` } });
  await page.goto(`/s/${CONV}`);
  const conv = page.getByTestId("conversation-session");
  await expect(conv.getByTestId("message-assistant").filter({ hasText: "最初の応答" })).toBeVisible();
  const group = conv.getByTestId("notice-group");
  await expect(group).toHaveCount(1);
  await expect(group.getByTestId("notice-group-line")).toContainText("通知 3 件");
  // no row with an English name of a notice
  await expect(conv.getByText("permission_check_status")).toHaveCount(0);
  await expect(conv.getByText(/^(alpha|beta|gamma)_new/)).toHaveCount(0);
  await group.getByTestId("notice-group-line").click();
  const items = group.getByTestId("notice-group-item");
  await expect(items).toHaveCount(3);
  await expect(items.first()).toContainText("alpha_new");
  expect(await noSideScroll(page)).toBe(true);
});
