import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteRequest } from "../src/request-delete.js";
import { RequestError } from "../src/request-openspec.js";
import { DEFAULT_TOOLS, json, mockOpenspec, type Answer, type Handler } from "./helpers/openspec-mock.js";

const listRow = (extra: Record<string, unknown> = {}) => ({ id: "r1", title: "依頼 1", status: "todo", change: "c1", store: ["s"], ...extra });

function handlers(rows: unknown[], over: { delete?: Handler; change?: Handler } = {}): Record<string, Handler> {
  return {
    list: () => json({ requirements: rows }),
    delete: over.delete ?? ((args) => json({ id: args.id })),
    change: over.change ?? ((args) => json({ change: args.name })),
  };
}

const refused = (reason: string, code = "BAD_USER_INPUT") => (e: unknown) => e instanceof RequestError && e.reason === reason && e.code === code;

test("delete: a todo request with a change is deleted with its change (change delete with the requirement), once", async () => {
  const mock = mockOpenspec(handlers([listRow()]));
  assert.deepEqual(await deleteRequest("s", "r1", mock.options), { id: "r1", title: "依頼 1", change: "c1" });
  assert.deepEqual(mock.calls.map((c) => c.name), ["list", "change"]);
  assert.deepEqual(mock.named("change")[0]?.args, { store: "s", operation: "delete", name: "c1", requirement: "r1" });
  assert.equal(mock.named("delete").length, 0);
});

test("delete: a draft request with no change is deleted alone (delete the requirement), once", async () => {
  const mock = mockOpenspec(handlers([listRow({ status: "draft", change: undefined, title: null })]));
  assert.deepEqual(await deleteRequest("s", "r1", mock.options), { id: "r1", title: "", change: null });
  assert.deepEqual(mock.named("delete")[0]?.args, { store: "s", artifact: "requirement", id: "r1" });
  assert.equal(mock.named("change").length, 0);
});

test("delete: the list is read again just before and only it decides (a request that went on to doing is refused, nothing sent)", async () => {
  const mock = mockOpenspec(handlers([listRow({ status: "doing" })]));
  await assert.rejects(deleteRequest("s", "r1", mock.options), refused("not_deletable"));
  assert.equal(mock.named("list").length, 1);
  assert.equal(mock.named("change").length + mock.named("delete").length, 0);
});

test("delete: every status except draft and todo is refused as not_deletable", async () => {
  for (const status of ["plan", "doing", "done", "archived", "blocked", "", undefined, 3]) {
    const mock = mockOpenspec(handlers([listRow({ status })]));
    await assert.rejects(deleteRequest("s", "r1", mock.options), refused("not_deletable"), String(status));
    assert.equal(mock.named("change").length + mock.named("delete").length, 0, String(status));
  }
});

test("delete: more than one store is refused as multiple_stores, nothing sent", async () => {
  const mock = mockOpenspec(handlers([listRow({ store: ["s", "t"] })]));
  await assert.rejects(deleteRequest("s", "r1", mock.options), refused("multiple_stores"));
  assert.equal(mock.named("change").length + mock.named("delete").length, 0);
});

test("delete: a change that another request is linked to is refused as change_shared, nothing sent", async () => {
  const mock = mockOpenspec(handlers([listRow(), listRow({ id: "r2", title: "別の依頼", status: "done" })]));
  await assert.rejects(deleteRequest("s", "r1", mock.options), refused("change_shared"));
  assert.equal(mock.named("change").length, 0);
});

test("delete: another request with a different change does not stop it; a request with no change is not 'shared'", async () => {
  const mock = mockOpenspec(handlers([listRow({ change: undefined }), listRow({ id: "r2", change: "c2" }), listRow({ id: "r3", change: undefined })]));
  assert.equal((await deleteRequest("s", "r1", mock.options)).change, null);
  assert.equal(mock.named("delete").length, 1);
});

test("delete: a request that is no longer listed is NOT_FOUND (already gone), nothing sent", async () => {
  const mock = mockOpenspec(handlers([listRow({ id: "other" })]));
  await assert.rejects(deleteRequest("s", "r1", mock.options), (e: unknown) => e instanceof RequestError && e.code === "NOT_FOUND");
  assert.equal(mock.named("change").length + mock.named("delete").length, 0);
});

test("delete: OpenSpec MCP cannot be reached before sending — EXTERNAL_UNAVAILABLE, nothing deleted", async () => {
  const down = new TypeError("fetch failed");
  await assert.rejects(
    deleteRequest("s", "r1", { url: "http://openspec.example/mcp", fetch: async () => { throw down; } }),
    (e: unknown) => e instanceof RequestError && e.code === "EXTERNAL_UNAVAILABLE" && /何も消していません/.test(e.message) && e.reason === undefined,
  );
  const cut = mockOpenspec({ list: () => ({ drop: true }) });
  await assert.rejects(deleteRequest("s", "r1", cut.options), (e: unknown) => e instanceof RequestError && e.code === "EXTERNAL_UNAVAILABLE" && /何も消していません/.test(e.message));
});

test("delete: a tool that OpenSpec MCP does not have — nothing is sent, the missing tool is named", async () => {
  const { change: _change, ...withoutChange } = DEFAULT_TOOLS;
  const mock = mockOpenspec(handlers([listRow()]), withoutChange);
  await assert.rejects(deleteRequest("s", "r1", mock.options), (e: unknown) => e instanceof RequestError && e.reason === "unsupported_by_openspec_mcp" && e.missing?.[0] === "change");
  assert.equal(mock.named("change").length, 0);
  const { delete: _delete, ...withoutDelete } = DEFAULT_TOOLS;
  const alone = mockOpenspec(handlers([listRow({ change: undefined })]), withoutDelete);
  await assert.rejects(deleteRequest("s", "r1", alone.options), (e: unknown) => e instanceof RequestError && e.reason === "unsupported_by_openspec_mcp" && e.missing?.[0] === "delete");
  assert.equal(alone.named("delete").length, 0);
});

test("delete: a tool whose input is missing is not sent either", async () => {
  const mock = mockOpenspec(handlers([listRow()]), { ...DEFAULT_TOOLS, change: ["store", "operation", "name"] });
  await assert.rejects(deleteRequest("s", "r1", mock.options), (e: unknown) => e instanceof RequestError && e.missing?.[0] === "change (入力 requirement)");
  assert.equal(mock.named("change").length, 0);
});

test("delete: OpenSpec MCP answers a failure after the send — delete_failed, sent once, not sent again", async () => {
  const mock = mockOpenspec(handlers([listRow()], { change: () => ({ text: "cannot delete the change", isError: true }) }));
  await assert.rejects(deleteRequest("s", "r1", mock.options), (e: unknown) => refused("delete_failed", "EXTERNAL_UNAVAILABLE")(e) && /cannot delete the change/.test((e as Error).message));
  assert.equal(mock.named("change").length, 1);
});

test("delete: the connection is cut after the send — outcome_unknown, sent once, not sent again", async () => {
  for (const [rows, tool] of [[[listRow()], "change"], [[listRow({ change: undefined })], "delete"]] as const) {
    const lost: Answer = { drop: true };
    const mock = mockOpenspec(handlers([...rows], { change: () => lost, delete: () => lost }));
    await assert.rejects(deleteRequest("s", "r1", mock.options), refused("outcome_unknown", "OUTCOME_UNKNOWN"), tool);
    assert.equal(mock.named(tool).length, 1, `${tool} sent once`);
  }
});

test("delete: an answer that cannot be read after the send is outcome_unknown (empty, wrong shape), sent once", async () => {
  for (const text of ["", "[]", '{"id": 3}', "two words", '{"other": "x"}']) {
    const mock = mockOpenspec(handlers([listRow({ change: undefined })], { delete: () => ({ text }) }));
    await assert.rejects(deleteRequest("s", "r1", mock.options), refused("outcome_unknown", "OUTCOME_UNKNOWN"), JSON.stringify(text));
    assert.equal(mock.named("delete").length, 1);
  }
});

test("delete: a bare token or a JSON string answer is a success", async () => {
  for (const text of ["r1", '"r1"']) {
    const mock = mockOpenspec(handlers([listRow({ change: undefined })], { delete: () => ({ text }) }));
    assert.equal((await deleteRequest("s", "r1", mock.options)).id, "r1");
  }
});

test("delete: a blank id is an input error and OpenSpec MCP is not called", async () => {
  const mock = mockOpenspec(handlers([]));
  await assert.rejects(deleteRequest("s", " ", mock.options), (e: unknown) => e instanceof RequestError && e.code === "BAD_USER_INPUT");
  assert.deepEqual(mock.calls, []);
});
