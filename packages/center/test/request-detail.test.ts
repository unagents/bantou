import assert from "node:assert/strict";
import { test } from "node:test";
import { readRequestDetail } from "../src/request-detail.js";
import { RequestError } from "../src/request-openspec.js";
import { json, mockOpenspec, type Handler } from "./helpers/openspec-mock.js";

const ROOT = "/store/changes/c1";

type Row = Record<string, unknown>;
const row = (extra: Row = {}): Row => ({ id: "r1", title: "依頼 1", status: "todo", change: "c1", store: ["s"], schema: "spec-driven", updatedAt: 1000, ...extra });

const STATUS = {
  changeName: "c1",
  artifacts: [
    { id: "proposal", status: "done" },
    { id: "specs", status: "done" },
    { id: "design", status: "ready" },
    { id: "tasks", status: "blocked" },
  ],
  changeRoot: ROOT,
  artifactPaths: {
    proposal: { outputPath: "proposal.md", existingOutputPaths: [`${ROOT}/proposal.md`] },
    specs: { outputPath: "specs/**/*.md", existingOutputPaths: [`${ROOT}/specs/alpha/spec.md`, `${ROOT}/specs/beta/spec.md`] },
    design: { outputPath: "design.md", existingOutputPaths: [] },
    tasks: { outputPath: "tasks.md", existingOutputPaths: [] },
  },
};

/** 本物の OpenSpec MCP と同じ形の答え。`docs` は文書ごとの本文（鍵 = `artifact` か `artifact/capability`）。 */
function handlers(over: { rows?: Row[]; body?: string; status?: unknown; docs?: Record<string, string>; show?: Handler; statusHandler?: Handler } = {}): Record<string, Handler> {
  const docs = over.docs ?? {};
  return {
    list: () => json({ requirements: over.rows ?? [row()] }),
    show: (args) => {
      if (over.show) return over.show(args);
      if (args.artifact === "requirement") {
        return json({ requirements: [{ id: args.id, title: "依頼 1（show）", status: "doing", change: "c1", updatedAt: 2000, body: over.body ?? "---\nproject: p1\nkind: feature\nprotocol: spec-driven\ntags: [a, b]\n---\n# 本文\n" }] });
      }
      const key = args.capability ? `${args.artifact}/${args.capability}` : String(args.artifact);
      return key in docs ? json({ id: args.artifact, body: docs[key] }) : { text: `no document ${key}`, isError: true };
    },
    status: over.statusHandler ?? (() => json(over.status ?? STATUS)),
    schemas: () => json([{ name: "spec-driven", artifacts: ["proposal", "specs", "design", "tasks"] }]),
  };
}

const read = (mock: ReturnType<typeof mockOpenspec>, id = "r1") => readRequestDetail("s", id, mock.options);

test("detail: lane is the list's status word (not the show's), the basic items and the body without the block", async () => {
  const mock = mockOpenspec(handlers());
  const detail = await read(mock);
  assert.equal(detail.lane, "todo", "show says doing, the list says todo");
  assert.equal(detail.title, "依頼 1（show）");
  assert.equal(detail.project, "p1");
  assert.equal(detail.kind, "feature");
  assert.equal(detail.protocol, "spec-driven");
  assert.deepEqual(detail.tags, ["a", "b"]);
  assert.equal(detail.change, "c1");
  assert.equal(detail.updatedAt, 2000);
  assert.equal(detail.body, "# 本文\n");
  assert.equal(detail.deletable, true);
  // list → show (by id) → status, in store `s`
  assert.deepEqual(mock.calls.slice(0, 3).map((c) => c.name), ["list", "show", "status"]);
  assert.deepEqual(mock.calls[0]?.args, { store: "s", artifact: "requirement" });
  assert.deepEqual(mock.calls[1]?.args, { store: "s", artifact: "requirement", id: "r1" });
  assert.deepEqual(mock.calls[2]?.args, { store: "s", requirement: "r1", args: ["--json"] });
});

test("detail: no frontmatter gives empty items and the whole body", async () => {
  const detail = await read(mockOpenspec(handlers({ body: "# T\nproject: x\n" })));
  assert.deepEqual([detail.project, detail.kind, detail.protocol, detail.tags, detail.body], ["", "", "", [], "# T\nproject: x\n"]);
});

test("detail: steps are always empty and history is empty with a no_source row", async () => {
  const detail = await read(mockOpenspec(handlers()));
  assert.deepEqual(detail.steps, []);
  assert.deepEqual(detail.history, []);
  const history = detail.missingSources.filter((m) => m.item === "history");
  assert.equal(history.length, 1);
  assert.equal(history[0]?.reason, "no_source");
  assert.match(history[0]?.detail ?? "", /履歴を取り出せる元がありません/);
});

test("detail: artifacts keep the order of status; present = done; specs one element per capability (in the order of the files)", async () => {
  const detail = await read(mockOpenspec(handlers({ docs: { proposal: "# P", "specs/alpha": "# A", "specs/beta": "# B" } })));
  assert.deepEqual(
    detail.artifacts?.map((a) => [a.name, a.capability, a.status, a.present]),
    [
      ["proposal", null, "done", true],
      ["specs", "alpha", "done", true],
      ["specs", "beta", "done", true],
      ["design", null, "ready", false],
      ["tasks", null, "blocked", false],
    ],
  );
  assert.deepEqual(detail.missingSources.filter((m) => m.item === "artifact"), []);
});

test("detail: no artifacts when the request has no change; a read of status is not made", async () => {
  const mock = mockOpenspec(handlers({ rows: [row({ change: undefined })], show: () => json({ requirements: [{ id: "r1", body: "b" }] }) }));
  const detail = await read(mock);
  assert.equal(detail.change, null);
  assert.deepEqual(detail.artifacts, []);
  assert.equal(mock.named("status").length, 0);
});

test("detail: approval is read from the document's frontmatter (a dated approval), absent otherwise", async () => {
  const mock = mockOpenspec(handlers({
    docs: {
      proposal: "---\napproval: approved\napproved_at: 2026-12-01\n---\n# P",
      "specs/alpha": "# A without a block",
      "specs/beta": "---\napproval: approved\n---\n# B (no day)",
    },
  }));
  const detail = await read(mock);
  const approvals = detail.artifacts?.map((a) => [a.name, a.capability, a.approval]);
  assert.deepEqual(approvals, [
    ["proposal", null, { approved: true, approvedAt: "2026-12-01" }],
    ["specs", "alpha", { approved: false }],
    ["specs", "beta", { approved: false }],
    ["design", null, { approved: false }],
    ["tasks", null, { approved: false }],
  ]);
});

test("detail: a requirement's artifact value approved alone is not approval (the frontmatter with a day is the only approval)", async () => {
  const mock = mockOpenspec(handlers({
    rows: [row({ artifacts: { proposal: "approved", specs: "approved", design: "ready", tasks: "blocked" } })],
    docs: { proposal: "# P", "specs/alpha": "# A", "specs/beta": "# B" },
  }));
  const detail = await read(mock);
  assert.deepEqual(detail.artifacts?.map((a) => a.approval.approved), [false, false, false, false, false]);
  assert.deepEqual(detail.artifacts?.map((a) => a.approval.approvedAt), [undefined, undefined, undefined, undefined, undefined]);
});

test("detail: a document that cannot be read has no approval and is not a missing row; the others are still given", async () => {
  const detail = await read(mockOpenspec(handlers({ docs: { "specs/beta": "---\napproval: approved\napproved_at: 2026-12-02\n---\nB" } })));
  assert.deepEqual(detail.artifacts?.map((a) => a.approval.approved), [false, false, true, false, false]);
  assert.deepEqual(detail.missingSources.filter((m) => m.item === "artifact"), []);
});

test("detail: a day that does not exist is no approval", async () => {
  const detail = await read(mockOpenspec(handlers({ docs: { proposal: "---\napproval: approved\napproved_at: 2026-02-30\n---\nP" } })));
  assert.equal(detail.artifacts?.[0]?.approval.approved, false);
});

test("detail: capabilities that cannot be taken give a row naming the artifact; the others are given", async () => {
  const status = { ...STATUS, artifactPaths: { ...STATUS.artifactPaths, specs: { outputPath: "specs/**/*.md", existingOutputPaths: [] } } };
  const detail = await read(mockOpenspec(handlers({ status, docs: { proposal: "# P" } })));
  assert.deepEqual(detail.artifacts?.map((a) => a.name), ["proposal", "design", "tasks"]);
  const rows = detail.missingSources.filter((m) => m.item === "artifact");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.artifact, "specs");
  assert.equal(rows[0]?.reason, "unreadable");
});

test("detail: status that does not answer gives artifacts null and one unreadable row (no artifact named)", async () => {
  const detail = await read(mockOpenspec(handlers({ statusHandler: () => ({ text: "change is archived", isError: true }) })));
  assert.equal(detail.artifacts, null);
  const rows = detail.missingSources.filter((m) => m.item === "artifact");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]?.reason, rows[0]?.artifact, rows[0]?.detail], ["unreadable", null, "change is archived"]);
  assert.equal(detail.body, "# 本文\n", "the body is still given");
});

test("detail: status that is cut off is unavailable; an answer that does not fit is unreadable", async () => {
  const cut = await read(mockOpenspec(handlers({ statusHandler: () => ({ drop: true }) })));
  assert.equal(cut.missingSources.find((m) => m.item === "artifact")?.reason, "unavailable");
  const odd = await read(mockOpenspec(handlers({ statusHandler: () => json({ nothing: true }) })));
  assert.equal(odd.missingSources.find((m) => m.item === "artifact")?.reason, "unreadable");
});

test("detail: OpenSpec MCP without status gives a row that says what is missing; nothing is sent to status", async () => {
  const mock = mockOpenspec(handlers(), { list: ["store", "artifact"], show: ["store", "id", "artifact", "change", "capability"] });
  const detail = await read(mock);
  assert.equal(detail.artifacts, null);
  const rowOf = detail.missingSources.find((m) => m.item === "artifact");
  assert.equal(rowOf?.reason, "unreadable");
  assert.match(rowOf?.detail ?? "", /status/);
  assert.equal(mock.named("status").length, 0);
});

test("detail: a body that cannot be read — body null, the four items null, a body row; title and lane are still given", async () => {
  const mock = mockOpenspec(handlers({ show: (args) => (args.artifact === "requirement" ? { text: "no such requirement", isError: true } : json({ body: "" })) }));
  const detail = await read(mock);
  assert.equal(detail.body, null);
  assert.deepEqual([detail.project, detail.kind, detail.protocol, detail.tags], [null, null, null, null]);
  assert.equal(detail.title, "依頼 1");
  assert.equal(detail.lane, "todo");
  const bodyRow = detail.missingSources.find((m) => m.item === "body");
  assert.equal(bodyRow?.reason, "not_found");
  assert.match(bodyRow?.detail ?? "", /no such requirement/);
});

test("detail: show that does not return the request, is cut off, or is not offered — three reasons for the body row", async () => {
  const none = await read(mockOpenspec(handlers({ show: () => json({ requirements: [] }) })));
  assert.equal(none.missingSources.find((m) => m.item === "body")?.reason, "not_found");
  const cut = await read(mockOpenspec(handlers({ show: (args) => (args.artifact === "requirement" ? { drop: true } : json({ body: "" })) })));
  assert.equal(cut.missingSources.find((m) => m.item === "body")?.reason, "unavailable");
  const lacking = await read(mockOpenspec(handlers(), { list: ["store", "artifact"], status: ["store", "requirement", "args"] }));
  assert.equal(lacking.missingSources.find((m) => m.item === "body")?.reason, "show_unsupported");
  assert.equal(lacking.body, null);
});

test("detail: the request is not listed — NOT_FOUND", async () => {
  await assert.rejects(read(mockOpenspec(handlers({ rows: [row({ id: "other" })] }))), (e: unknown) => e instanceof RequestError && e.code === "NOT_FOUND");
});

test("detail: OpenSpec MCP cannot be reached — unreadable items with the cause, not an empty request", async () => {
  const down = new TypeError("fetch failed");
  const detail = await readRequestDetail("s", "r1", { url: "http://openspec.example/mcp", fetch: async () => { throw down; } });
  assert.deepEqual([detail.title, detail.lane, detail.project, detail.kind, detail.protocol, detail.tags, detail.change, detail.updatedAt, detail.body, detail.artifacts], Array(10).fill(null));
  assert.equal(detail.id, "r1");
  assert.equal(detail.deletable, false);
  assert.ok(detail.missingSources.some((m) => m.item === "body" && m.reason === "unavailable" && m.kind === "external_unavailable"));
  assert.ok(detail.missingSources.some((m) => m.item?.startsWith("title, status")));
});

test("detail: a list that cannot be read is the same as unreachable (the cause is in the rows)", async () => {
  const detail = await read(mockOpenspec({ list: () => ({ text: "store is unavailable", isError: true }) }));
  assert.equal(detail.title, null);
  assert.ok(detail.missingSources.some((m) => m.detail.includes("store is unavailable")));
});

test("detail: deletable is true only for a draft or a todo list status (a missing or blank status is not)", async () => {
  const cases: [unknown, boolean][] = [["draft", true], ["todo", true], ["plan", false], ["doing", false], ["done", false], ["archived", false], ["", false], [undefined, false], [" ", false], ["blocked", false]];
  for (const [status, deletable] of cases) {
    const detail = await read(mockOpenspec(handlers({ rows: [row({ status })], show: () => json({ requirements: [{ id: "r1", body: "b" }] }) })));
    assert.equal(detail.deletable, deletable, JSON.stringify(status));
  }
});

test("detail: an archived change — artifacts from the list's keys in the order of the schema, specs is an unreadable row, no status call", async () => {
  const rows = [row({ status: "archived", artifacts: { tasks: "done", specs: "done", proposal: "done", design: "ready", extra: "done" } })];
  const mock = mockOpenspec(handlers({ rows, docs: { proposal: "---\napproval: approved\napproved_at: 2026-12-03\n---\nP", tasks: "T", extra: "E" } }));
  const detail = await read(mock);
  assert.equal(detail.lane, "archived");
  assert.deepEqual(
    detail.artifacts?.map((a) => [a.name, a.status, a.present]),
    [["proposal", "done", true], ["design", "ready", false], ["tasks", "done", true], ["extra", "done", true]],
    "the schema order, then what the schema does not have in the key order",
  );
  assert.deepEqual(detail.artifacts?.[0]?.approval, { approved: true, approvedAt: "2026-12-03" });
  const rowOf = detail.missingSources.filter((m) => m.item === "artifact");
  assert.equal(rowOf.length, 1);
  assert.deepEqual([rowOf[0]?.artifact, rowOf[0]?.reason], ["specs", "unreadable"]);
  assert.equal(mock.named("status").length, 0);
  assert.equal(detail.deletable, false);
});

test("detail: an archived change whose schema cannot be read keeps the key order; no artifacts in the list is an unreadable row", async () => {
  const noSchema = handlers({ rows: [row({ status: "archived", schema: undefined, artifacts: { tasks: "done", proposal: "done" } })], docs: { proposal: "P", tasks: "T" } });
  const detail = await read(mockOpenspec(noSchema));
  assert.deepEqual(detail.artifacts?.map((a) => a.name), ["tasks", "proposal"]);
  const none = await read(mockOpenspec(handlers({ rows: [row({ status: "archived" })] })));
  assert.deepEqual(none.artifacts, []);
  assert.equal(none.missingSources.find((m) => m.item === "artifact")?.reason, "unreadable");
});

test("detail: the answers are not kept — a second read calls OpenSpec MCP again and shows the new state", async () => {
  let status = "todo";
  const mock = mockOpenspec({ ...handlers(), list: () => json({ requirements: [row({ status })] }) });
  assert.equal((await read(mock)).lane, "todo");
  status = "doing";
  assert.equal((await read(mock)).lane, "doing");
  assert.equal(mock.named("list").length, 2);
});
