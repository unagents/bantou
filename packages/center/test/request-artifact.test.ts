import assert from "node:assert/strict";
import { test } from "node:test";
import { readRequestArtifact } from "../src/request-artifact.js";
import { RequestError } from "../src/request-openspec.js";
import { json, mockOpenspec, type Handler } from "./helpers/openspec-mock.js";

const ROOT = "/store/changes/c1";
const STATUS = {
  changeName: "c1",
  artifacts: [{ id: "proposal", status: "done" }, { id: "specs", status: "done" }, { id: "design", status: "ready" }],
  changeRoot: ROOT,
  artifactPaths: {
    proposal: { outputPath: "proposal.md", existingOutputPaths: [`${ROOT}/proposal.md`] },
    specs: { outputPath: "specs/**/*.md", existingOutputPaths: [`${ROOT}/specs/alpha/spec.md`] },
    design: { outputPath: "design.md", existingOutputPaths: [] },
  },
};
const listRow = (extra: Record<string, unknown> = {}) => ({ id: "r1", title: "T", status: "doing", change: "c1", store: ["s"], ...extra });

function handlers(over: { rows?: unknown[]; docs?: Record<string, string> } = {}): Record<string, Handler> {
  const docs = over.docs ?? { proposal: "---\napproval: approved\napproved_at: 2026-12-01\n---\n# 提案\n", "specs/alpha": "# alpha\n", design: "" };
  return {
    list: () => json({ requirements: over.rows ?? [listRow()] }),
    status: () => json(STATUS),
    show: (args) => {
      const key = args.capability ? `${args.artifact}/${args.capability}` : String(args.artifact);
      return key in docs ? json({ id: args.artifact, body: docs[key] }) : { text: `no document ${key}`, isError: true };
    },
  };
}

const failsWith = (code: string) => (e: unknown) => e instanceof RequestError && e.code === code;

test("artifact: a document is read after status confirms the name, and the frontmatter is cut", async () => {
  const mock = mockOpenspec(handlers());
  const got = await readRequestArtifact("s", "r1", "proposal", undefined, mock.options);
  assert.deepEqual(got, { name: "proposal", capability: null, content: "# 提案\n" });
  assert.deepEqual(mock.calls.map((c) => c.name), ["list", "status", "show"]);
  assert.deepEqual(mock.calls[2]?.args, { store: "s", change: "c1", artifact: "proposal" });
});

test("artifact: a specs document is read with its capability", async () => {
  const mock = mockOpenspec(handlers());
  const got = await readRequestArtifact("s", "r1", "specs", "alpha", mock.options);
  assert.deepEqual(got, { name: "specs", capability: "alpha", content: "# alpha\n" });
  assert.deepEqual(mock.named("show")[0]?.args, { store: "s", change: "c1", artifact: "specs", capability: "alpha" });
});

test("artifact: a name that status does not list is an input error and show is not sent", async () => {
  const mock = mockOpenspec(handlers());
  await assert.rejects(readRequestArtifact("s", "r1", "tasks", undefined, mock.options), failsWith("BAD_USER_INPUT"));
  assert.equal(mock.named("show").length, 0);
});

test("artifact: capability missing, extra, or not in the list are input errors and show is not sent", async () => {
  for (const [name, capability] of [["specs", undefined], ["proposal", "alpha"], ["specs", "gamma"], ["design", "x"]] as const) {
    const mock = mockOpenspec(handlers());
    await assert.rejects(readRequestArtifact("s", "r1", name, capability, mock.options), failsWith("BAD_USER_INPUT"), `${name}/${capability}`);
    assert.equal(mock.named("show").length, 0, `${name}/${capability}`);
  }
});

test("artifact: a blank name is an input error and nothing is called", async () => {
  const mock = mockOpenspec(handlers());
  await assert.rejects(readRequestArtifact("s", "r1", " ", undefined, mock.options), failsWith("BAD_USER_INPUT"));
  assert.deepEqual(mock.calls, []);
});

test("artifact: the request is not listed or has no change — NOT_FOUND and show is not sent", async () => {
  const none = mockOpenspec(handlers({ rows: [] }));
  await assert.rejects(readRequestArtifact("s", "r1", "proposal", undefined, none.options), failsWith("NOT_FOUND"));
  const noChange = mockOpenspec(handlers({ rows: [listRow({ change: undefined })] }));
  await assert.rejects(readRequestArtifact("s", "r1", "proposal", undefined, noChange.options), failsWith("NOT_FOUND"));
  assert.equal(none.named("show").length + noChange.named("show").length, 0);
});

test("artifact: archived — the name is checked against the list's keys; specs is refused; a plain document is read without status", async () => {
  const rows = [listRow({ status: "archived", artifacts: { proposal: "done", specs: "done" } })];
  const mock = mockOpenspec(handlers({ rows }));
  const got = await readRequestArtifact("s", "r1", "proposal", undefined, mock.options);
  assert.equal(got.content, "# 提案\n");
  assert.equal(mock.named("status").length, 0);
  await assert.rejects(readRequestArtifact("s", "r1", "specs", "alpha", mock.options), failsWith("BAD_USER_INPUT"));
  await assert.rejects(readRequestArtifact("s", "r1", "design", undefined, mock.options), failsWith("BAD_USER_INPUT"));
  await assert.rejects(readRequestArtifact("s", "r1", "proposal", "alpha", mock.options), failsWith("BAD_USER_INPUT"));
  assert.equal(mock.named("show").length, 1, "only the plain document was read");
});

test("artifact: a document that cannot be read is a failure that says why, not an empty text", async () => {
  const mock = mockOpenspec(handlers({ docs: {} }));
  await assert.rejects(readRequestArtifact("s", "r1", "proposal", undefined, mock.options), (e: unknown) => e instanceof RequestError && e.code === "EXTERNAL_UNAVAILABLE" && /no document proposal/.test(e.message));
});

test("artifact: OpenSpec MCP without show — the missing tool is named and nothing is sent to it", async () => {
  const mock = mockOpenspec(handlers(), { list: ["store", "artifact"], status: ["store", "requirement", "args"] });
  await assert.rejects(readRequestArtifact("s", "r1", "proposal", undefined, mock.options), (e: unknown) => e instanceof RequestError && e.reason === "unsupported_by_openspec_mcp" && e.missing?.[0] === "show");
  assert.equal(mock.named("show").length, 0);
});

test("artifact: nothing is kept — a second read reads the document again", async () => {
  const mock = mockOpenspec(handlers());
  await readRequestArtifact("s", "r1", "proposal", undefined, mock.options);
  await readRequestArtifact("s", "r1", "proposal", undefined, mock.options);
  assert.equal(mock.named("show").length, 2);
});
