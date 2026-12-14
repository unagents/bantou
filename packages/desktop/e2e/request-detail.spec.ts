import { join } from "node:path";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import type { RequestSeed, SessionChangesReply } from "./mock/bantou";
import { boardSeed } from "./seed";

// The request detail that a row of the Changes list opens (the modal over the list), its preview, its deletion and the older
// centers. The mock stands in for the center's `sessionRequest` / `sessionRequestArtifact` / `deleteSessionRequest`.
// REQUEST_SHOTS=<dir> saves the screens.

type Mock = {
  sessionChangesRequests: string[];
  requestReads: string[];
  artifactReads: string[];
  deleteCalls: string[];
  setRequest: (id: string, patch: RequestSeed) => void;
  setSessionChanges: (session: string, reply: SessionChangesReply) => void;
  releaseDelete: () => void;
};

const mock = <T>(page: Page, fn: (m: Mock) => T, arg?: unknown) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `return (${f})(m, a)`) as (m: unknown, a: unknown) => T)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);

const reads = (page: Page) => mock(page, (m) => m.requestReads);
const artifactReads = (page: Page) => mock(page, (m) => m.artifactReads);
const deleteCalls = (page: Page) => mock(page, (m) => m.deleteCalls);
const listRequests = (page: Page) => mock(page, (m) => m.sessionChangesRequests.length);

const session = "agent-messenger";
const items = (page: Page) => page.getByTestId("changes-item");
const detail = (page: Page) => page.getByTestId("request-detail");
const open = (page: Page, index = 0) => items(page).nth(index).getByTestId("changes-item-open").click();

/** Waits until the element's scale-in is over: its transform is the identity and its box stays the same for 2 frames. */
const settled = (el: Locator) =>
  expect
    .poll(() =>
      el.evaluate(
        (node) =>
          new Promise<boolean>((done) => {
            const box = () => JSON.stringify(node.getBoundingClientRect());
            const still = () => getComputedStyle(node).transform === "none" || new DOMMatrix(getComputedStyle(node).transform).isIdentity;
            const a = box();
            requestAnimationFrame(() => requestAnimationFrame(() => done(still() && box() === a)));
          }),
      ),
    )
    .toBe(true);

async function shot(page: Page, name: string) {
  // wait out the modal's fade so the picture shows it settled
  if (process.env.REQUEST_SHOTS) await page.waitForTimeout(700);
  if (process.env.REQUEST_SHOTS) await page.screenshot({ path: join(process.env.REQUEST_SHOTS, `desktop-${name}.png`) });
}

const base = { ...boardSeed, sessions: [session] };
const withRequest = (id: string, request: RequestSeed, status = "todo") => ({
  ...base,
  sessionChanges: { [session]: { rows: [{ name: "add-login", id, title: request.title ?? "ログインを足す", status }] } },
  requests: { [id]: request },
});

const PROPOSAL = "# Proposal\n\nログインを足す。";

// ---- opening and closing ----

test.describe("opening and closing", () => {
  test.use({
    seed: {
      ...base,
      sessionChanges: {
        [session]: {
          rows: [
            { name: "shared", id: "r1", title: "一つ目", status: "todo" },
            { name: "shared", id: "r2", title: "二つ目", status: "doing" },
          ],
        },
      },
      requests: { r1: { title: "一つ目の依頼" }, r2: { title: "二つ目の依頼", lane: "doing" } },
    },
  });

  test("a row opens its request as a modal over the list; closing leaves the list as it was", async ({ page }) => {
    await page.goto("/");
    await expect(items(page)).toHaveCount(2);
    await shot(page, "list");
    const popups: string[] = [];
    page.on("popup", (p) => popups.push(p.url()));
    await open(page, 0);
    await expect(detail(page)).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    expect(await reads(page)).toEqual(["r1"]);
    // the list is still there behind it, and no other app or window was opened
    await expect(items(page)).toHaveCount(2);
    expect(popups).toEqual([]);
    await page.getByTestId("request-detail-close").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(items(page)).toHaveCount(2);
    await expect(items(page).getByTestId("changes-item-status")).toHaveText(["todo", "doing"]);
    await expect(page.locator(`[data-testid=side-row][data-name="${session}"]`)).toHaveAttribute("aria-current", "true");
  });

  test("the second of two rows of one change opens the second request", async ({ page }) => {
    await page.goto("/");
    await open(page, 1);
    await expect(page.getByRole("dialog").getByRole("heading", { name: "二つ目の依頼" })).toBeVisible();
    await expect(page.getByTestId("lane-badge")).toHaveText("doing");
    expect(await reads(page)).toEqual(["r2"]);
  });
});

// ---- the fields ----

test.describe("a request with a frontmatter", () => {
  test.use({
    seed: withRequest("r1", {
      title: "ログインを足す",
      lane: "plan",
      project: "bantou",
      kind: "feature",
      protocol: "dev-flow",
      tags: ["auth", "ui"],
      change: "add-login",
      body: "# 見出し\n\n本文の段落。\n\n<b>raw</b> と ![図の説明](http://example.test/a.png) と [リンク](http://example.test/)",
    }, "plan"),
  });

  test("shows the lane, title, project, kind, protocol, tags, updated time and the body as Markdown without raw HTML, images or links", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByRole("dialog").getByRole("heading", { name: "ログインを足す" })).toBeVisible();
    await expect(page.getByTestId("lane-badge")).toHaveText("plan");
    await expect(page.getByTestId("managed-project")).toHaveText("bantou");
    await expect(page.getByTestId("managed-kind")).toHaveText("feature");
    await expect(page.getByTestId("managed-protocol")).toHaveText("dev-flow");
    await expect(page.getByTestId("managed-tags")).toHaveText("authui");
    // an ISO 8601 string is read as a time (not "—")
    await expect(page.getByTestId("managed-updated")).toHaveText(/^2026-12-0[12] \d\d:\d\d$/);
    const md = page.getByTestId("request-body").getByTestId("markdown");
    await expect(md.getByRole("heading", { name: "見出し" })).toBeVisible();
    await expect(md).toContainText("本文の段落。");
    // HTML is text, the image is its description, the link is text only; nothing opens
    await expect(md).toContainText("<b>raw</b>");
    await expect(md).toContainText("図の説明");
    await expect(md).toContainText("リンク");
    await expect(md.locator("b, img, a, script")).toHaveCount(0);
    await shot(page, "detail");
  });
});

test.describe("a request without a frontmatter", () => {
  test.use({ seed: withRequest("r1", { body: "# 本文だけ\n\n全文が出る。" }) });

  test("project and kind are —, protocol is 未設定, tags are —, and the whole body shows", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("managed-project")).toHaveText("—");
    await expect(page.getByTestId("managed-kind")).toHaveText("—");
    await expect(page.getByTestId("managed-protocol")).toHaveText("未設定");
    await expect(page.getByTestId("managed-tags")).toHaveText("—");
    await expect(page.getByTestId("request-body").getByTestId("markdown")).toContainText("全文が出る。");
  });
});

test.describe("a body that cannot be read", () => {
  test.use({
    seed: withRequest("r1", {
      body: null,
      missingSources: [{ item: "body", service: "open_spec", kind: "unavailable", reason: "unavailable", detail: "connection refused" }],
    }),
  });

  test("says why in the body's place, shows 読めません for the managed items and lists the body as not read", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("body-unreadable")).toHaveText("openspec-mcp に届かないため、本文を読めません");
    for (const id of ["managed-project", "managed-kind", "managed-protocol", "managed-tags"]) await expect(page.getByTestId(id)).toHaveText("読めません");
    await expect(page.getByTestId("missing-sources")).toContainText("読み出せていない情報があります");
    await expect(page.getByTestId("missing-source")).toHaveCount(1);
    await expect(page.getByTestId("missing-source").first()).toContainText("本文");
    await expect(page.getByTestId("request-body").getByTestId("markdown")).toHaveCount(0);
    await shot(page, "detail-unreadable");
  });
});

test.describe("a title and a lane that cannot be read", () => {
  test.use({ seed: withRequest("r1", { title: null, lane: null, deletable: false }) });
  test("show that they could not be read, not an empty request", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("title-unreadable")).toBeVisible();
    await expect(page.getByTestId("lane-unreadable")).toBeVisible();
    await expect(page.getByTestId("lane-badge")).toHaveCount(0);
  });
});

test.describe("OpenSpec MCP cannot be reached / the request is gone", () => {
  test.use({
    seed: {
      ...base,
      sessionChanges: { [session]: { rows: [{ name: "a", id: "down", title: "届かない", status: "todo" }, { name: "b", id: "gone", title: "無い", status: "todo" }] } },
      requests: {
        down: { readError: { message: "openspec-mcp に接続できない", code: "EXTERNAL_UNAVAILABLE" } },
        gone: { readError: { message: "依頼が見つからない", code: "NOT_FOUND" } },
      },
    },
  });

  test("an unreachable center shows what could not be read and why (no empty request); a missing request says it is not found", async ({ page }) => {
    await page.goto("/");
    await open(page, 0);
    await expect(page.getByTestId("request-detail-error")).toContainText("openspec-mcp に届かないため、読めません");
    await expect(page.getByTestId("request-detail-error")).toContainText("openspec-mcp に接続できない");
    await expect(page.getByTestId("request-fields")).toHaveCount(0);
    await page.getByTestId("request-detail-close").click();
    await open(page, 1);
    await expect(page.getByTestId("request-detail-error")).toContainText("この依頼は見つかりません");
  });
});

// ---- steps, history, notice ----

test.describe("steps, history and the notice", () => {
  test.use({
    seed: withRequest("r1", {
      missingSources: [{ item: "history", service: "bantou", kind: "no_source", reason: "no_source", detail: "履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、openspec-mcp にも履歴がありません）" }],
    }),
  });

  test("steps and history say there is nothing to read them from; the unsupported notice shows, with no agent pane and no edit link", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("steps-empty")).toContainText("protocol の手順を読む元がありません");
    await expect(page.getByTestId("history-empty")).toHaveText("履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、openspec-mcp にも履歴がありません）");
    await expect(page.getByTestId("history")).not.toContainText("履歴はまだありません");
    await expect(page.getByTestId("history-entry")).toHaveCount(0);
    await expect(page.getByTestId("missing-source").filter({ hasText: "履歴" })).toHaveCount(1);
    await expect(page.getByTestId("missing-source").filter({ hasText: "履歴" })).toHaveText("履歴: 履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、openspec-mcp にも履歴がありません）");
    await expect(page.getByTestId("unsupported")).toHaveText("承認・修正の指示・質問への回答: この画面では未対応です");
    await expect(page.getByTestId("unsupported")).not.toContainText(/decideApproval|answerQuestion/);
    await expect(page.getByRole("dialog")).not.toContainText("エージェントは未接続");
    await expect(page.getByRole("dialog")).not.toContainText("登録の画面で編集");
  });
});

// ---- a title of three lines ----

test.describe("a long title", () => {
  test.use({
    seed: withRequest(
      "r1",
      {
        title: "プロジェクトでの絞り込みを全メニュー横断の機能にし、メニュー選択の上部にプロジェクトのセレクトボックスを出す。選択の解除も同じ箱でできるようにし、つけ外しのたびに表示を切り替える",
        change: "add-global-filter",
        lane: "doing",
        body: Array.from({ length: 30 }, (_, i) => `段落 ${i + 1}。`).join("\n\n"),
        artifacts: [{ name: "proposal", status: "done", present: true }, { name: "design", status: "done", present: true }],
        contents: { proposal: PROPOSAL, design: PROPOSAL },
      },
      "doing",
    ),
  });

  test("the header keeps its padding (the body does not squeeze it)", async ({ page }) => {
    await page.goto("/");
    await open(page);
    const dialog = page.getByRole("dialog");
    const title = dialog.getByRole("heading").first();
    await expect(title).toBeVisible();
    // the modal scales in (200 ms): measure once it has settled (no transform, the same box for 2 frames)
    await settled(dialog);
    const t = (await title.boundingBox())!;
    const d = (await dialog.boundingBox())!;
    // the title starts inside the dialog by the header's own padding (16 px), not at its edge
    expect(t.y - d.y).toBeGreaterThanOrEqual(16);
    // and it stops short of the close button (which sits in the header's corner)
    const close = (await dialog.getByRole("button").first().boundingBox())!;
    expect(t.x + t.width).toBeLessThanOrEqual(close.x);
    await shot(page, "detail-long-title");
    await page.getByTestId("artifact-step-open").last().scrollIntoViewIfNeeded();
    await shot(page, "detail-long-title-artifacts");
  });
});

// ---- artifacts and the preview ----

test.describe("artifacts", () => {
  test.use({
    seed: withRequest(
      "r1",
      {
        change: "add-login",
        lane: "plan",
        artifacts: [
          { name: "proposal", status: "done", present: true, approval: { approved: true, approvedAt: "2026-12-01" } },
          { name: "specs", capability: "login", status: "done", present: true },
          { name: "specs", capability: "session", status: "done", present: true },
          { name: "design", status: "ready", present: false },
          { name: "tasks", status: "blocked", present: false },
        ],
        contents: {
          proposal: PROPOSAL,
          "specs:login": "# login の spec",
          "specs:session": { error: "openspec-mcp が答えない" },
        },
      },
      "plan",
    ),
  });

  test("the status list keeps the order and words; only done ones are frames and cards (a spec per capability); a missing one says its status", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("artifact-status")).toHaveCount(5);
    await expect(page.getByTestId("artifact-status-word")).toHaveText(["done", "done", "done", "ready", "blocked"]);
    await expect(page.getByTestId("artifact-status").nth(0)).toContainText("proposal");
    await expect(page.getByTestId("artifact-status").nth(4)).toContainText("tasks");
    await expect(page.getByTestId("artifact-step")).toHaveCount(3);
    await expect(page.getByTestId("artifact-card")).toHaveCount(3);
    await expect(page.getByTestId("artifact-step-capability")).toHaveText(["login", "session"]);
    await expect(page.getByTestId("artifacts-empty").filter({ hasText: "design" })).toContainText("まだありません（状態: ready）");
    await expect(page.getByTestId("artifacts-empty").filter({ hasText: "tasks" })).toContainText("まだありません（状態: blocked）");
    // only the approved document shows a badge, with its date
    await expect(page.getByTestId("artifact-step-approval")).toHaveCount(1);
    await expect(page.getByTestId("artifact-step-approval")).toHaveText("承認済み（承認日 2026-12-01）");
    await expect(page.getByTestId("artifact-card-approval")).toHaveCount(1);
  });

  test("a preview reads the content each time it opens (loading, then Markdown), closes, and reads again on reopening", async ({ page }) => {
    await page.goto("/");
    await open(page);
    expect(await artifactReads(page)).toEqual([]);
    await page.getByTestId("artifact-step-open").first().click();
    await expect(page.getByTestId("artifact-preview")).toBeVisible();
    await expect(page.getByTestId("artifact-preview").getByRole("heading", { name: "Proposal" })).toBeVisible();
    await expect(page.getByTestId("artifact-preview")).toContainText("ログインを足す。");
    expect(await artifactReads(page)).toEqual(["r1/proposal"]);
    await shot(page, "preview");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("artifact-preview")).toHaveCount(0);
    // the detail underneath is still open
    await expect(detail(page)).toBeVisible();
    await page.getByTestId("artifact-card").first().click();
    await expect(page.getByTestId("artifact-preview")).toContainText("ログインを足す。");
    expect(await artifactReads(page)).toEqual(["r1/proposal", "r1/proposal"]);
  });

  test("a document that cannot be read shows the cause as a failure, not an empty preview", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await page.getByTestId("artifact-step-open").nth(2).click();
    await expect(page.getByTestId("artifact-preview-failed")).toContainText("openspec-mcp が答えない");
    await expect(page.getByTestId("artifact-preview").getByTestId("markdown")).toHaveCount(0);
  });
});

test.describe("an empty answer for an artifact", () => {
  test.use({
    seed: withRequest("r1", { change: "c", artifacts: [{ name: "proposal", status: "done", present: true }], contents: { proposal: "" } }),
  });
  test("is a failure, not an empty preview", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await page.getByTestId("artifact-step-open").click();
    await expect(page.getByTestId("artifact-preview-failed")).toContainText("空の答え");
  });
});

test.describe("artifact notes", () => {
  test.use({
    seed: {
      ...base,
      sessionChanges: {
        [session]: {
          rows: [
            { name: "no-change", id: "n", title: "change 無し" },
            { name: "empty", id: "e", title: "成果物無し" },
            { name: "unread", id: "u", title: "読めない" },
          ],
        },
      },
      requests: {
        n: { change: null, artifacts: [] },
        e: { change: "empty", artifacts: [] },
        u: {
          change: "unread",
          artifacts: null,
          missingSources: [{ item: "artifacts", service: "open_spec", kind: "unavailable", reason: "unavailable", detail: "status が答えない" }],
        },
      },
    },
  });

  test("no change, no artifacts yet, and artifacts that cannot be read each say so", async ({ page }) => {
    await page.goto("/");
    await open(page, 0);
    await expect(page.getByTestId("artifacts-empty")).toHaveText("change が未記入のため、成果物はありません。");
    await page.getByTestId("request-detail-close").click();
    await open(page, 1);
    await expect(page.getByTestId("artifacts-empty")).toHaveText("成果物はまだありません。");
    await page.getByTestId("request-detail-close").click();
    await open(page, 2);
    await expect(page.getByTestId("missing-sources")).toContainText("status が答えない");
    await expect(page.getByTestId("artifacts-empty")).toHaveCount(0);
  });
});

// ---- reload ----

test.describe("reloading", () => {
  test.use({
    seed: withRequest("r1", { change: "add-login", lane: "todo", artifacts: [{ name: "proposal", status: "ready", present: false }] }),
  });

  test("is not automatic (30 s later nothing was read again); 読み込み直す reads again and shows the new lane and artifacts", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("lane-badge")).toHaveText("todo");
    await expect(page.getByTestId("artifact-step")).toHaveCount(0);
    await page.clock.fastForward(30_000);
    expect(await reads(page)).toEqual(["r1"]);
    await expect(page.getByTestId("lane-badge")).toHaveText("todo");
    await mock(page, (m) => m.setRequest("r1", { lane: "doing", artifacts: [{ name: "proposal", status: "done", present: true }], contents: { proposal: "# Proposal\n\nログインを足す。" } }));
    await page.getByTestId("reload").click();
    await expect.poll(() => reads(page)).toEqual(["r1", "r1"]);
    await expect(page.getByTestId("lane-badge")).toHaveText("doing");
    await expect(page.getByTestId("artifact-step")).toHaveCount(1);
  });
});

// ---- deletion ----

test.describe("deletion", () => {
  const deletable = (id: string, extra: RequestSeed = {}): RequestSeed => ({ title: `依頼 ${id}`, change: "foo", lane: "todo", ...extra });
  test.use({
    seed: {
      ...base,
      sessionChanges: {
        [session]: {
          rows: [
            { name: "foo", id: "ok", title: "消せる", status: "todo" },
            { name: "p", id: "plan", title: "plan の依頼", status: "plan" },
            { name: "d", id: "doing", title: "doing の依頼", status: "doing" },
            { name: "x", id: "done", title: "done の依頼", status: "done" },
          ],
        },
      },
      requests: {
        ok: deletable("ok", { deleteHeld: true }),
        plan: { lane: "plan", deletable: false },
        doing: { lane: "doing", deletable: false },
        done: { lane: "done", deletable: false },
      },
    },
  });

  test("the button shows only for a todo; the confirmation names the title, that it cannot be undone and the change; cancelling sends nothing", async ({ page }) => {
    await page.goto("/");
    for (const [index, shown] of [[0, true], [1, false], [2, false], [3, false]] as const) {
      await open(page, index);
      await expect(page.getByTestId("lane-badge")).toBeVisible();
      await expect(page.getByTestId("delete-request")).toHaveCount(shown ? 1 : 0);
      await page.getByTestId("request-detail-close").click();
    }
    await open(page, 0);
    await page.getByTestId("delete-request").click();
    await expect(page.getByTestId("delete-modal")).toBeVisible();
    await expect(page.getByTestId("delete-title")).toContainText("依頼 ok");
    await expect(page.getByTestId("delete-warning")).toHaveText("この操作は元に戻せません。");
    await expect(page.getByTestId("delete-change")).toHaveText("change『foo』も一緒に消えます。");
    expect(await deleteCalls(page)).toEqual([]);
    await shot(page, "delete-confirm");
    await page.getByTestId("delete-cancel").click();
    await expect(page.getByTestId("delete-modal")).toHaveCount(0);
    await expect(detail(page)).toBeVisible();
    expect(await deleteCalls(page)).toEqual([]);
  });

  test("while it is sent the dialog cannot be closed or pressed again; on success the detail closes and the list is read at once without the row", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    await expect(items(page)).toHaveCount(4);
    await open(page, 0);
    await page.getByTestId("delete-request").click();
    const listBefore = await listRequests(page);
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByTestId("delete-sending")).toBeVisible();
    await expect(page.getByTestId("delete-confirm")).toBeDisabled();
    await expect(page.getByTestId("delete-cancel")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("delete-modal")).toBeVisible();
    expect(await deleteCalls(page)).toEqual(["ok"]);
    // the row is not removed by the screen before the center answers
    await expect(items(page)).toHaveCount(4);
    await mock(page, (m) => m.releaseDelete());
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // read again now (no 15 s wait: the clock does not move), and the row is gone
    await expect.poll(() => listRequests(page)).toBe(listBefore + 1);
    await expect(items(page)).toHaveCount(3);
    await expect(items(page).getByTestId("changes-item-title")).toHaveText(["plan の依頼", "doing の依頼", "done の依頼"]);
    expect(await deleteCalls(page)).toEqual(["ok"]);
  });
});

test.describe("deletion without a change", () => {
  test.use({ seed: withRequest("r1", { change: null, lane: "todo" }) });
  test("a request with no change shows no change line in the confirmation", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await page.getByTestId("delete-request").click();
    await expect(page.getByTestId("delete-title")).toBeVisible();
    await expect(page.getByTestId("delete-change")).toHaveText("この依頼の change も一緒に消えます。");
  });
});

test.describe("deletion that fails", () => {
  const failing = (deleteError: NonNullable<RequestSeed["deleteError"]>): RequestSeed => ({ title: "依頼", change: "foo", lane: "todo", deleteError });
  test.use({
    seed: {
      ...base,
      sessionChanges: {
        [session]: {
          rows: ["moved", "shared", "stores", "failed", "unknown", "tools", "down", "gone", "cut"].map((id) => ({ name: `c-${id}`, id, title: `行 ${id}`, status: "todo" })),
        },
      },
      requests: {
        moved: failing({ message: "x", code: "BAD_USER_INPUT", reason: "not_deletable" }),
        shared: failing({ message: "x", code: "BAD_USER_INPUT", reason: "change_shared" }),
        stores: failing({ message: "x", code: "BAD_USER_INPUT", reason: "multiple_stores" }),
        failed: failing({ message: "x", code: "EXTERNAL_UNAVAILABLE", reason: "delete_failed" }),
        unknown: failing({ message: "x", code: "OUTCOME_UNKNOWN", reason: "outcome_unknown" }),
        tools: failing({ message: "x", code: "EXTERNAL_UNAVAILABLE", reason: "unsupported_by_openspec_mcp", missing: ["delete", "change"] }),
        down: failing({ message: "x", code: "EXTERNAL_UNAVAILABLE" }),
        gone: failing({ message: "x", code: "NOT_FOUND" }),
        cut: { title: "依頼", change: "foo", lane: "todo", deleteNoAnswer: true },
      },
    },
  });

  const attempt = async (page: Page, index: number) => {
    await open(page, index);
    await page.getByTestId("delete-request").click();
    await page.getByTestId("delete-confirm").click();
  };

  for (const [index, id, reason] of [
    [0, "moved", "todo より先に進んでいるため削除できません。"],
    [1, "shared", "同じ change に別の依頼が紐づいており、一緒に消えてしまうため削除しませんでした。"],
    [2, "stores", "複数の store に属しているため削除しませんでした。"],
    [5, "tools", "openspec-mcp が未対応のため、何も消していません（欠けているツール: delete、change）。"],
    [6, "down", "openspec-mcp に届かないため、何も消していません。"],
  ] as const) {
    test(`${id}: the reason is shown with the dialog and the detail left open, and nothing is sent again`, async ({ page }) => {
      await page.goto("/");
      await attempt(page, index);
      await expect(page.getByTestId("delete-reason")).toHaveText(reason);
      await expect(page.getByTestId("delete-modal")).toBeVisible();
      await expect(detail(page)).toBeVisible();
      expect(await deleteCalls(page)).toEqual([id]);
      if (id === "moved") await shot(page, "delete-failed");
      await page.getByTestId("delete-cancel").click();
      await expect(page.getByTestId("delete-modal")).toHaveCount(0);
      await expect(items(page)).toHaveCount(9);
    });
  }

  for (const [index, id, reason, closes] of [
    [3, "failed", "openspec-mcp が削除に失敗しました。一部だけ消えている場合があります。", false],
    [4, "unknown", "消えたか分かりません。自動では送り直しません。", true],
    [8, "cut", "削除が届いたか分かりません。一覧で確かめてください。", true],
  ] as const) {
    test(`${id}: says so, does not send again, reads the detail and the list again; closing the dialog ${closes ? "closes the detail" : "keeps the detail"}`, async ({ page }) => {
      await page.goto("/");
      const before = await listRequests(page);
      await attempt(page, index);
      await expect(page.getByTestId("delete-reason")).toContainText(reason);
      if (id === "cut") await expect(page.getByTestId("delete-reason")).not.toContainText("削除できませんでした");
      await expect.poll(() => reads(page)).toEqual([id, id]);
      await expect.poll(() => listRequests(page)).toBeGreaterThan(before);
      expect(await deleteCalls(page)).toEqual([id]);
      await expect(page.getByTestId("delete-modal")).toBeVisible();
      await page.getByTestId("delete-cancel").click();
      await expect(page.getByTestId("delete-modal")).toHaveCount(0);
      if (closes) await expect(page.getByRole("dialog")).toHaveCount(0);
      else await expect(detail(page)).toBeVisible();
    });
  }

  test("a request that is already gone closes the detail and reads the list again at once", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    await expect(items(page)).toHaveCount(9);
    const before = await listRequests(page);
    await attempt(page, 7);
    await expect(page.getByTestId("delete-reason")).toHaveText("既に消えています。一覧を読み直します。");
    // nothing is read when the failure is shown (not the detail, not the list): that waits for the dialog to close
    expect(await reads(page)).toEqual(["gone"]);
    expect(await listRequests(page)).toBe(before);
    await page.getByTestId("delete-cancel").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // the list is read again once, at once (the clock does not move, so it is not the 15 s refresh)
    await expect.poll(() => listRequests(page)).toBe(before + 1);
    expect(await deleteCalls(page)).toEqual(["gone"]);
  });
});

test.describe("a request that moved on after it was opened", () => {
  test.use({ seed: withRequest("r1", { change: "foo", lane: "todo", deleteError: { message: "x", code: "BAD_USER_INPUT", reason: "not_deletable" } }) });
  test("deleting refuses with the not-deletable reason and removes nothing", async ({ page }) => {
    await page.goto("/");
    await open(page);
    await expect(page.getByTestId("delete-request")).toBeVisible();
    await mock(page, (m) => m.setRequest("r1", { lane: "doing" }));
    await page.getByTestId("delete-request").click();
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByTestId("delete-reason")).toHaveText("todo より先に進んでいるため削除できません。");
    await expect(items(page)).toHaveCount(1);
  });
});

// ---- an older center ----

test.describe("a center that does not know the request detail", () => {
  test.use({ seed: { ...withRequest("r1", {}), centerWithoutRequestDetail: true } });
  test("opening says the center does not support the detail, and shows no empty request", async ({ page }) => {
    await page.goto("/");
    await expect(items(page)).toHaveCount(1);
    await open(page);
    await expect(page.getByTestId("request-detail-error")).toContainText("この center は詳細に未対応です");
    await expect(page.getByTestId("request-fields")).toHaveCount(0);
    await expect(page.getByTestId("delete-request")).toHaveCount(0);
  });
});
