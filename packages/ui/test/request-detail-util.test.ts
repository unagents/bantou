// The cases of binone's tests/requests.test.ts and tests/requestContent.test.ts that belong to the detail screen, written
// against the center's SessionRequestDetail (a few cases changed on purpose: see the comments).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  areaNotes,
  approvalShown,
  approvalText,
  artifactArea,
  BODY_UNREADABLE_TEXT,
  currentStep,
  describeArtifactUnreadable,
  describeBodyUnreadable,
  describeHistoryNoSource,
  describeMissingSource,
  describeRequestFailure,
  formatDateTime,
  HISTORY_NO_SOURCE_TEXT,
  isBodyUnreadable,
  laneShown,
  managedView,
  missingArtifactSources,
  missingReasonText,
  newestFirst,
  previewView,
  statusList,
  stepStatusText,
  STEPS_NO_SOURCE_TEXT,
  titleState,
  UNSUPPORTED_OPERATIONS_TEXT,
} from "../api/request-detail-util";
import type { RequestArtifact, RequestMissingSource, RequestStep, SessionRequestDetail } from "../types";

const row = (over: Partial<RequestMissingSource> = {}): RequestMissingSource => ({ service: "open_spec", kind: "external_unavailable", detail: "x", ...over });
const entry = (over: Partial<RequestArtifact> = {}): RequestArtifact => ({ name: "proposal", status: "done", present: true, approval: { approved: false }, ...over });
const detailOf = (over: Partial<SessionRequestDetail> = {}): SessionRequestDetail => ({
  id: "r", title: "t", lane: "todo", project: "p", kind: "task", protocol: "spec", tags: ["x"], change: null, updatedAt: 2, body: "b",
  steps: [], history: [], artifacts: [], missingSources: [], deletable: true, ...over,
});

describe("a body that cannot be read", () => {
  test("is told from a null body or a row of the body in the missing sources, not from an empty one", () => {
    assert.equal(isBodyUnreadable(detailOf({ body: null })), true);
    assert.equal(isBodyUnreadable(detailOf({ missingSources: [row({ item: "body" })] })), true);
    assert.equal(isBodyUnreadable(detailOf({ missingSources: [row({ item: "title" }), row()] })), false);
    assert.equal(isBodyUnreadable(detailOf({ body: "" })), false);
  });

  test("says why, in the sentence of the reason the center gives", () => {
    const body = (reason?: string | null, detail = "the center's sentence") => [row({ item: "other", detail: "x", reason: "not_found" }), row({ item: "body", detail, reason })];
    assert.equal(describeBodyUnreadable(body("change_not_set")), "change が未記入のため、openspec-mcp から本文を読めません");
    assert.equal(describeBodyUnreadable(body("show_unsupported")), "接続先の openspec-mcp が、本文を読む操作（show）に未対応です");
    assert.equal(describeBodyUnreadable(body("not_found")), "openspec-mcp に、この依頼の本文が見つかりません");
    assert.equal(describeBodyUnreadable(body("unavailable")), "openspec-mcp に届かないため、本文を読めません");
  });

  test("falls back to the plain sentence with the center's detail when the reason is missing or unknown", () => {
    for (const reason of [undefined, null, "", "something_new"]) assert.equal(describeBodyUnreadable([row({ item: "body", detail: "the center's sentence", reason })]), "本文を取り出せません（the center's sentence）");
  });

  test("falls back to the old sentence when there is no body item or no detail", () => {
    assert.equal(BODY_UNREADABLE_TEXT, "本文を取り出せません（openspec-mcp に本文を読む口がありません）");
    assert.equal(describeBodyUnreadable([]), BODY_UNREADABLE_TEXT);
    assert.equal(describeBodyUnreadable(undefined), BODY_UNREADABLE_TEXT);
    assert.equal(describeBodyUnreadable([row({ item: "body", detail: " ", reason: "something_new" })]), BODY_UNREADABLE_TEXT);
  });
});

describe("describeMissingSource", () => {
  test("names the service and why it is missing", () => {
    const d = describeMissingSource(row({ detail: "x" }));
    assert.equal(d.name, "openspec");
    assert.ok(d.reason.includes("未接続"));
    assert.ok(describeMissingSource(row({ service: "bantou", kind: "invalid_input" })).reason.includes("未対応"));
    assert.equal(describeMissingSource(row({ service: "openspec" })).name, "openspec");
  });

  test("says the same sentence in the list as in the body's place", () => {
    for (const reason of ["change_not_set", "show_unsupported", "not_found", "unavailable"]) {
      const source = row({ item: "body", reason });
      const listed = describeMissingSource(source);
      assert.equal(listed.reason, describeBodyUnreadable([source]));
      assert.equal(listed.reason, missingReasonText(reason));
      assert.ok(!listed.reason.includes("未接続"));
      assert.equal(listed.name, "openspec");
      assert.equal(listed.detail, "x");
    }
    assert.ok(missingReasonText("show_unsupported")!.includes("未対応"));
  });

  test("does not give a body's reason to another item", () => {
    for (const item of ["title", "tags", undefined, null]) assert.equal(describeMissingSource(row({ item, reason: "show_unsupported" })).reason, "未接続（届きません）");
    assert.equal(describeMissingSource(row({ item: "title", service: "bantou", kind: "internal", reason: "not_found" })).reason, "読み出しに失敗しました");
  });

  test("keeps the kind's wording without a reason, or with one not known here", () => {
    for (const r of [undefined, null, "something_new"]) assert.equal(describeMissingSource(row({ item: "body", reason: r })).reason, "未接続（届きません）");
    assert.equal(missingReasonText(undefined), undefined);
    assert.equal(missingReasonText(""), undefined);
    assert.equal(missingReasonText("something_new"), undefined);
    assert.equal(describeMissingSource(row({ item: "body", kind: "not_found" })).reason, "未対応（この情報を返せません）");
    assert.equal(describeMissingSource(row({ item: "body", kind: "external_outcome_unknown" })).reason, "結果が分かりません");
    assert.equal(describeMissingSource(row({ item: "body", kind: "internal" })).reason, "読み出しに失敗しました");
  });

  test("the history row says there is nothing to read it from, with the center's detail", () => {
    const d = describeMissingSource(row({ item: "history", service: "bantou", kind: "not_found", reason: "no_source", detail: "履歴を取り出せる元がありません" }));
    assert.deepEqual(d, { name: "履歴", reason: "取り出せる元がありません", detail: "履歴を取り出せる元がありません" });
  });
});

describe("the managed items", () => {
  test("show the values read", () => {
    const v = managedView(detailOf());
    assert.deepEqual([v.project.text, v.kindItem.text, v.protocol.text], ["p", "task", "spec"]);
    assert.deepEqual(v.tags.map((t) => t.text), ["x"]);
  });

  test("say 読めません, not empty, when a row of the body is among the missing sources", () => {
    const v = managedView(detailOf({ missingSources: [row({ item: "body", reason: "unavailable" })], project: "", kind: "", tags: [], protocol: "", body: null }));
    for (const item of [v.project, v.kindItem, v.protocol]) assert.deepEqual(item, { kind: "unreadable", text: "読めません" });
    assert.equal(v.tagsUnreadable, true);
  });

  test("are empty when the request was read but has no frontmatter (project 「—」, kind 「—」, protocol 「未設定」, tags 「—」)", () => {
    const v = managedView(detailOf({ project: "", kind: "", tags: [], protocol: "" }));
    assert.equal(v.project.kind, "empty");
    assert.deepEqual(v.project, { kind: "empty", text: "—" });
    assert.deepEqual(v.kindItem, { kind: "empty", text: "—" });
    assert.deepEqual(v.protocol, { kind: "empty", text: "未設定" });
    assert.equal(v.tagsUnreadable, false);
    assert.deepEqual(v.tags, []);
  });

  test("are 読めません, and nothing throws, when the center gave them as null (the request could not be drawn)", () => {
    const d = detailOf({ lane: null, title: null, project: null, kind: null, tags: null, protocol: null, change: null });
    const v = managedView(d);
    assert.equal(v.project.kind, "unreadable");
    assert.equal(v.tagsUnreadable, true);
    assert.equal(laneShown(d), null);
  });

  test("a null tags list alone is unreadable tags", () => {
    assert.equal(managedView(detailOf({ tags: null })).tagsUnreadable, true);
  });
});

describe("the lane, the title and the time", () => {
  test("shows no lane when the lane is null, and the lane (the word of the list) when it is given", () => {
    assert.equal(laneShown(detailOf({ lane: null })), null);
    assert.equal(laneShown(detailOf()), "todo");
    assert.equal(laneShown(detailOf({ lane: "archived" })), "archived");
  });

  test("the title is unreadable only when it is null, and 無題 when it is empty", () => {
    assert.equal(titleState(null), "unreadable");
    assert.equal(titleState(""), "untitled");
    assert.equal(titleState("t"), "titled");
  });

  test("the update time is read from ms or an ISO string; an unreadable one is a dash", () => {
    assert.match(formatDateTime(1_700_000_000_000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.match(formatDateTime("2026-12-01T00:00:00Z"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    for (const v of [null, undefined, "x", Number.NaN]) assert.equal(formatDateTime(v as never), "—");
  });
});

describe("steps and history", () => {
  test("history sorts newest first and keeps order for equal times", () => {
    const sorted = newestFirst([
      { source: "bantou", atMs: 1, summary: "a" },
      { source: "bantou", atMs: 3, summary: "b" },
      { source: "bantou", atMs: 3, summary: "c" },
    ]);
    assert.deepEqual(sorted.map((e) => e.summary), ["b", "c", "a"]);
  });

  test("finds the current step", () => {
    const step = (key: string, position: number, status: RequestStep["status"]): RequestStep => ({ key, position, status });
    assert.equal(currentStep([]), null);
    assert.equal(currentStep([step("a", 0, "done"), step("c", 2, "pending"), step("b", 1, "active")])?.key, "b");
    assert.equal(currentStep([step("a", 0, "done"), step("b", 1, "pending")])?.key, "b");
    assert.equal(currentStep([step("a", 0, "done")]), null);
    assert.deepEqual(["done", "active", "pending"].map((s) => stepStatusText(s as never)), ["完了", "進行中", "これから"]);
  });

  test("the sentences for the steps and the history say there is no source (the center makes none up)", () => {
    assert.equal(STEPS_NO_SOURCE_TEXT, "protocol の手順を読む元がありません（openspec-mcp は手順の一覧を返しません）");
    assert.equal(describeHistoryNoSource([]), HISTORY_NO_SOURCE_TEXT);
    assert.ok(!HISTORY_NO_SOURCE_TEXT.includes("履歴はまだありません"));
    assert.equal(describeHistoryNoSource([row({ item: "history", reason: "no_source", detail: "元が無い" })]), "履歴を取り出せていません（元が無い）");
    assert.equal(UNSUPPORTED_OPERATIONS_TEXT, "承認・修正の指示・質問への回答: この画面では未対応です");
    assert.ok(!/decideApproval|answerQuestion/.test(UNSUPPORTED_OPERATIONS_TEXT));
  });
});

describe("missingArtifactSources", () => {
  test("keeps the rows of the generic mark, with or without a name, and not the rows of other items", () => {
    const sources = [
      row({ detail: "a" }),
      row({ kind: "invalid_input", detail: "b" }),
      row({ item: "body", detail: "c", reason: "unavailable" }),
      row({ item: "artifact", artifact: "proposal", detail: "d", reason: "unavailable" }),
      row({ item: "artifact", artifact: "specs", detail: "e", reason: "unreadable" }),
      row({ item: "artifact", detail: "f", reason: "unavailable" }),
    ];
    assert.deepEqual(missingArtifactSources(sources).map((s) => s.detail), ["d", "e", "f"]);
    assert.deepEqual(missingArtifactSources(sources.slice(0, 3)), []);
    assert.deepEqual(missingArtifactSources([]), []);
  });
});

describe("artifactArea", () => {
  const artifactRow = row({ item: "artifact", artifact: "proposal", detail: "down", reason: "unavailable" });
  const nameless = row({ item: "artifact", detail: "down", reason: "unavailable" });
  const base = (over: Partial<SessionRequestDetail> = {}) => detailOf({ change: "c-1", ...over });
  const empty = { noField: false, documents: [], absent: [], unreadable: [], unset: false, empty: false };

  test("1: no artifacts read is noField, and the rows that say why are kept (the center's `artifacts: null`)", () => {
    assert.deepEqual(artifactArea(base({ artifacts: null })), { ...empty, noField: true });
    // binone shows nothing but the one cause here; a center that read nothing says why in a row, which is kept so it is shown
    assert.deepEqual(artifactArea(base({ artifacts: null, missingSources: [artifactRow, nameless] })), { ...empty, noField: true, unreadable: [artifactRow, nameless] });
  });

  test("2: every row of the generic mark is collected, named or not, and the entries still show", () => {
    const area = artifactArea(base({ missingSources: [artifactRow, nameless], artifacts: [entry()] }));
    assert.deepEqual(area.unreadable, [artifactRow, nameless]);
    assert.deepEqual(area.documents.map((d) => d.name), ["proposal"]);
    const both = artifactArea(base({ missingSources: [{ ...artifactRow, artifact: "specs" }, nameless], artifacts: [entry({ name: "design" })] }));
    assert.equal(both.unreadable.length, 2);
    assert.deepEqual(both.documents.map((d) => d.name), ["design"]);
    assert.equal(both.empty, false);
  });

  test("an archived request shows proposal, design and tasks as documents, and specs as an unreadable row with its cause", () => {
    const specsRow = row({ item: "artifact", artifact: "specs", detail: "the list of capabilities cannot be had", reason: "unreadable" });
    const area = artifactArea(base({ lane: "archived", missingSources: [specsRow], artifacts: [entry(), entry({ name: "design" }), entry({ name: "tasks" })] }));
    assert.equal(area.noField, false);
    assert.deepEqual(area.documents.map((d) => d.name), ["proposal", "design", "tasks"]);
    assert.deepEqual(area.unreadable, [specsRow]);
    assert.ok(describeArtifactUnreadable(specsRow).includes("specs"));
  });

  test("rows of the body or of other items are not a warning of the area", () => {
    const area = artifactArea(base({ missingSources: [{ ...artifactRow, item: "body", artifact: undefined }, row({ service: "bantou", kind: "internal" })], artifacts: [entry()] }));
    assert.deepEqual(area.unreadable, []);
    assert.equal(area.documents.length, 1);
  });

  test("3: present entries are documents, the others are not there yet with their status word, in the order of the answer", () => {
    const area = artifactArea(base({
      artifacts: [
        entry({ name: "proposal" }),
        entry({ name: "design", status: "ready", present: false }),
        entry({ name: "tasks", status: "blocked", present: false }),
        entry({ name: "notes", status: "something_new", present: false }),
        entry({ name: "specs", capability: "a/b" }),
      ],
    }));
    assert.deepEqual(area.documents.map((d) => [d.name, d.capability]), [["proposal", undefined], ["specs", "a/b"]]);
    assert.deepEqual(area.absent, [
      { name: "design", status: "ready" },
      { name: "tasks", status: "blocked" },
      { name: "notes", status: "something_new" },
    ]);
    assert.ok(!JSON.stringify(area.documents).includes("done"));
    assert.equal(area.unset, false);
    assert.equal(area.empty, false);
  });

  test("identifies a document by its name and capability, in the order of the answer", () => {
    const area = artifactArea(base({ artifacts: [entry({ name: "specs", capability: "z" }), entry({ name: "specs", capability: "a" }), entry({ name: "design" })] }));
    assert.deepEqual(area.documents.map((d) => `${d.name}|${d.capability ?? ""}`), ["specs|z", "specs|a", "design|"]);
  });

  test("keeps the capability on the not-there-yet entries", () => {
    assert.deepEqual(artifactArea(base({ artifacts: [entry({ name: "specs", capability: "a/b", status: "ready", present: false })] })).absent, [{ name: "specs", capability: "a/b", status: "ready" }]);
  });

  test("a capability that is null (the center's null) is no capability", () => {
    assert.deepEqual(artifactArea(base({ artifacts: [entry({ capability: null })] })).documents, [{ name: "proposal", approval: { shown: false } }]);
  });

  test("4: no entries, no rows and no change is unset", () => {
    assert.deepEqual(artifactArea(base({ change: null })), { ...empty, unset: true });
    assert.deepEqual(artifactArea(base({ change: "" })), { ...empty, unset: true });
  });

  test("5: no entries, no rows and a change is no artifacts yet, without a status word", () => {
    assert.deepEqual(artifactArea(base()), { ...empty, empty: true });
  });

  test("an answer with only a proposal: there, its approval, not there yet with the word, unreadable with the cause", () => {
    assert.deepEqual(artifactArea(base({ artifacts: [entry()] })), { ...empty, documents: [{ name: "proposal", approval: { shown: false } }] });
    assert.equal(artifactArea(base({ change: null, artifacts: [entry()] })).documents.length, 1);
    for (const status of ["ready", "blocked", "something_new"]) assert.deepEqual(artifactArea(base({ artifacts: [entry({ status, present: false })] })), { ...empty, absent: [{ name: "proposal", status }] });
    const unreadable = artifactArea(base({ missingSources: [artifactRow] }));
    assert.deepEqual(unreadable.unreadable, [artifactRow]);
    assert.ok(describeArtifactUnreadable(unreadable.unreadable[0]!).includes("届かない"));
  });
});

describe("the approval badge (only an approved one with a day; none is made without a day)", () => {
  test("approved with a day shows the day as written; none or not approved shows nothing", () => {
    assert.deepEqual(approvalShown(entry({ approval: { approved: true, approvedAt: "2026-12-01" } })), { shown: true, approvedAt: "2026-12-01" });
    assert.deepEqual(approvalShown(entry()), { shown: false });
    assert.deepEqual(approvalShown(entry({ approval: { approved: false, approvedAt: "2026-12-01" } })), { shown: false });
    assert.equal(approvalText("2026-12-01"), "承認済み（承認日 2026-12-01）");
  });

  test("approved without a day (missing, null or empty) is not shown: there is no 「承認済み」 without a day", () => {
    for (const approvedAt of [undefined, null, ""]) assert.deepEqual(approvalShown(entry({ approval: { approved: true, approvedAt } })), { shown: false });
    assert.deepEqual(artifactArea(detailOf({ change: "c", artifacts: [entry({ approval: { approved: true } })] })).documents[0]!.approval, { shown: false });
    assert.deepEqual(approvalShown({} as never), { shown: false });
    assert.deepEqual(approvalShown(null), { shown: false });
  });

  test("the document of the area carries the shown approval", () => {
    const area = artifactArea(detailOf({ change: "c", artifacts: [entry({ name: "proposal" }), entry({ name: "design", approval: { approved: true, approvedAt: "2026-12-01" } })] }));
    assert.deepEqual(area.documents[0]!.approval, { shown: false });
    assert.deepEqual(area.documents[1]!.approval, { shown: true, approvedAt: "2026-12-01" });
  });
});

describe("the list of the artifacts' states", () => {
  const detail = (over: Partial<SessionRequestDetail> = {}) => ({ change: "c-1", artifacts: [] as RequestArtifact[] | null, ...over });

  test("returns the words as they are, in the order of the answer, done included", () => {
    assert.deepEqual(
      statusList(detail({ artifacts: [entry(), entry({ name: "design", status: "ready", present: false }), entry({ name: "tasks", status: "blocked", present: false }), entry({ name: "notes", status: "weird", present: false })] })),
      [{ name: "proposal", status: "done" }, { name: "design", status: "ready" }, { name: "tasks", status: "blocked" }, { name: "notes", status: "weird" }],
    );
  });

  test("carries the capability when the entry has one", () => {
    assert.deepEqual(statusList(detail({ artifacts: [entry({ name: "specs", capability: "a/b" }), entry({ name: "specs", capability: "c/d", status: "ready", present: false })] })), [
      { name: "specs", capability: "a/b", status: "done" },
      { name: "specs", capability: "c/d", status: "ready" },
    ]);
  });

  test("is empty with no artifacts, empty artifacts, or an empty change", () => {
    assert.deepEqual(statusList(detail({ artifacts: null })), []);
    assert.deepEqual(statusList(detail()), []);
    assert.deepEqual(statusList(detail({ change: null, artifacts: [entry()] })), []);
    assert.deepEqual(statusList(detail({ change: "", artifacts: [entry()] })), []);
  });
});

describe("an artifact that cannot be read", () => {
  const named = row({ item: "artifact", artifact: "proposal", detail: "connection refused", reason: "unavailable" });
  const nameless = row({ item: "artifact", detail: "connection refused", reason: "unavailable" });

  test("says openspec-mcp is not reached for unavailable, with the detail as it is", () => {
    const text = describeArtifactUnreadable(named);
    for (const part of ["届かない", "proposal", "connection refused"]) assert.ok(text.includes(part), part);
  });

  test("says openspec-mcp answered but it could not be read for unreadable, never that it is not reached", () => {
    const text = describeArtifactUnreadable({ ...named, kind: "invalid_input", reason: "unreadable", detail: "change 'c-9' not found" });
    assert.ok(text.includes("答えましたが"));
    assert.ok(!text.includes("届かない"));
    assert.ok(text.includes("change 'c-9' not found"));
  });

  test("says the same for a row without a name, with the word for artifacts in general", () => {
    const unavailable = describeArtifactUnreadable(nameless);
    assert.ok(unavailable.includes("成果物") && unavailable.includes("届かない") && !unavailable.includes("proposal"));
    const unreadable = describeArtifactUnreadable({ ...nameless, reason: "unreadable", detail: "refused: no access" });
    for (const part of ["成果物を読めませんでした", "答えましたが", "refused: no access"]) assert.ok(unreadable.includes(part), part);
    assert.ok(!unreadable.includes("届かない"));
  });

  test("does not say not reached in the sentence for 'answered', named or not", () => {
    for (const source of [named, nameless]) assert.ok(!describeArtifactUnreadable({ ...source, reason: "unreadable" }).includes("届かない"));
  });

  test("says the center gave no artifacts when there is no row", () => {
    assert.ok(describeArtifactUnreadable(null).includes("center が成果物の情報を返していません"));
  });

  test("gives the same sentence in the list at the top, and names the artifact only when the row has a name", () => {
    for (const reason of ["unavailable", "unreadable"]) {
      for (const source of [{ ...named, reason }, { ...nameless, reason }]) assert.equal(describeMissingSource(source).reason, describeArtifactUnreadable(source));
      assert.ok(describeMissingSource({ ...named, reason }).name.includes("proposal"));
      assert.ok(!describeMissingSource({ ...nameless, reason }).name.includes("proposal"));
    }
  });

  test("does not warn in the artifact area for a body row only", () => {
    const body = row({ item: "body", reason: "unavailable" });
    assert.deepEqual(missingArtifactSources([body]), []);
    const area = artifactArea(detailOf({ change: "c-1", missingSources: [body], artifacts: [] }));
    assert.deepEqual(area.unreadable, []);
    assert.equal(area.empty, true);
  });

  test("the notes of the area: rows warn, absent ones are quiet with their word, no change and no artifact say so", () => {
    const area = artifactArea(detailOf({ change: "c-1", missingSources: [named], artifacts: [entry({ name: "design", status: "ready", present: false }), entry({ name: "specs", capability: "a/b", status: "blocked", present: false })] }));
    const notes = areaNotes(area);
    assert.deepEqual(notes.map((n) => n.warn), [true, false, false]);
    assert.equal(notes[1]!.text, "design はまだありません（状態: ready）。");
    assert.equal(notes[2]!.text, "specs（a/b） はまだありません（状態: blocked）。");
    assert.equal(areaNotes(artifactArea(detailOf({ change: null, artifacts: [] })))[0]!.text, "change が未記入のため、成果物はありません。");
    assert.equal(areaNotes(artifactArea(detailOf({ change: "c", artifacts: [] })))[0]!.text, "成果物はまだありません。");
    // artifacts not read and no row: our own sentence; with a row, the row's cause only
    assert.equal(areaNotes(artifactArea(detailOf({ artifacts: null })))[0]!.warn, true);
    assert.equal(areaNotes(artifactArea(detailOf({ artifacts: null, missingSources: [named] }))).length, 1);
  });
});

describe("previewView", () => {
  test("is loading while fetching, with no content", () => {
    assert.deepEqual(previewView({ pending: true, data: null, error: null }), { kind: "loading" });
  });

  test("is a failure with the cause when the fetch failed, with no content", () => {
    const error = new Error("unreadable");
    const view = previewView({ pending: false, data: null, error });
    assert.deepEqual(view, { kind: "failed", error });
    assert.equal("text" in view, false);
  });

  test("is the content, unchanged, when a text came", () => {
    const text = "# Why\n\n本文\n";
    assert.deepEqual(previewView({ pending: false, data: { content: text }, error: null }), { kind: "content", text });
  });

  test("is never content for an empty text", () => {
    assert.equal(previewView({ pending: false, data: { content: "" }, error: null }).kind, "failed");
    assert.equal(previewView({ pending: false, data: { content: "  \n" }, error: null }).kind, "failed");
  });
});

describe("what a failed detail or preview says", () => {
  test("an older center is said not to support the detail, with its own text under it", () => {
    const r = describeRequestFailure({ message: "この center は詳細に未対応です", detail: "center が詳細に未対応です: Cannot query field", unsupported: true });
    assert.deepEqual(r, { title: "この center は詳細に未対応です", detail: "center が詳細に未対応です: Cannot query field" });
  });

  test("a request that is gone, openspec-mcp not reached, a lacking tool (named) and an unknown outcome are told apart", () => {
    assert.ok(describeRequestFailure({ message: "m", code: "NOT_FOUND" }).title.includes("見つかりません"));
    assert.ok(describeRequestFailure({ message: "m", code: "EXTERNAL_UNAVAILABLE" }).title.includes("届かない"));
    const lacking = describeRequestFailure({ message: "m", code: "EXTERNAL_UNAVAILABLE", reason: "unsupported_by_openspec_mcp", missing: ["show", "status"] }).title;
    assert.ok(lacking.includes("未対応") && lacking.includes("show、status"));
    assert.ok(describeRequestFailure({ message: "m", code: "OUTCOME_UNKNOWN" }).title.includes("分かりません"));
    assert.ok(describeRequestFailure({ message: "m", code: "BAD_USER_INPUT" }).title.includes("入力"));
  });

  test("another failure shows its own text once", () => {
    assert.deepEqual(describeRequestFailure({ message: "つながらない: x", detail: "つながらない: x" }), { title: "つながらない: x", detail: "" });
    assert.deepEqual(describeRequestFailure({ message: "m", code: "NOT_FOUND", detail: "no such request" }).detail, "no such request");
  });
});
