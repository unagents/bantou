import assert from "node:assert/strict";
import { test } from "node:test";
import { isDay, partDocument, readRequest } from "../src/request-frontmatter.js";

const none = { protocol: "", project: "", kind: "", tags: [] };

test("readRequest: reads the four items and leaves the body after the block", () => {
  const t = readRequest("---\nprotocol: spec-driven\nproject: binone\nkind: feature\ntags: [ui, perf]\naliases: [x]\n---\n# Title\n\nbody\n");
  assert.deepEqual(t.managed, { protocol: "spec-driven", project: "binone", kind: "feature", tags: ["ui", "perf"] });
  assert.equal(t.body, "# Title\n\nbody\n");
});

test("readRequest: a number reads as its text, a real keeps its written form", () => {
  assert.equal(readRequest("---\nproject: 2026\n---\nb").managed.project, "2026");
  assert.equal(readRequest("---\nproject: 1.50\n---\nb").managed.project, "1.50");
  assert.equal(readRequest("---\nproject: 0x10\n---\nb").managed.project, "16");
  assert.equal(readRequest("---\nproject: true\n---\nb").managed.project, "true");
});

test("readRequest: one string is one tag, a block list is a list, empty ones are dropped", () => {
  assert.deepEqual(readRequest("---\ntags: ui\n---\nb").managed.tags, ["ui"]);
  assert.deepEqual(readRequest("---\ntags:\n  - ui\n  - perf\n---\nb").managed.tags, ["ui", "perf"]);
  assert.deepEqual(readRequest("---\ntags: [ui, '', perf]\n---\nb").managed.tags, ["ui", "perf"]);
});

test("readRequest: missing items are empty and values of another form are empty; the block is still cut", () => {
  assert.deepEqual(readRequest("---\naliases: [x]\n---\nb"), { managed: none, body: "b" });
  assert.deepEqual(readRequest("---\ntags: {a: 1}\nkind: [a]\nproject: {b: 2}\n---\nb"), { managed: none, body: "b" });
  assert.equal(readRequest("---\naliases: [a, b]\nkind: bug\n---\nb").managed.kind, "bug");
});

test("readRequest: no block, an unclosed block, and a block that is no mapping leave all of the text as the body", () => {
  for (const text of [
    "# Title\nkind: feature\n",
    "---\nkind: feature\n# Title\n",
    "---\nkind: [a\n---\nb",
    "---\n- a\n- b\n---\nb",
    "---\njust text\n---\nb",
    "---\n---\nb",
    "",
  ]) {
    assert.deepEqual(readRequest(text), { managed: none, body: text }, JSON.stringify(text));
  }
});

test("readRequest: CRLF fences are fences", () => {
  const t = readRequest("---\r\nproject: p\r\n---\r\nbody");
  assert.equal(t.managed.project, "p");
  assert.equal(t.body, "body");
});

test("partDocument: approval needs both items, the day must exist; the block is cut", () => {
  const ok = partDocument("---\napproval: approved\napproved_at: 2026-12-01\n---\n# Doc\n");
  assert.deepEqual(ok, { approval: { approved: true, approvedAt: "2026-12-01" }, body: "# Doc\n" });
  assert.deepEqual(partDocument("---\napproval: approved\napproved_at: '2024-02-29'\n---\nx").approval, { approved: true, approvedAt: "2024-02-29" });
});

test("partDocument: no approval — a date missing, a date that does not exist, another word, or no block", () => {
  for (const text of [
    "---\napproval: approved\n---\nx",
    "---\napproved_at: 2026-12-01\n---\nx",
    "---\napproval: approved\napproved_at: 2026-02-30\n---\nx",
    "---\napproval: approved\napproved_at: 2023-02-29\n---\nx",
    "---\napproval: approved\napproved_at: 2026-13-01\n---\nx",
    "---\napproval: approved\napproved_at: 20261201\n---\nx",
    "---\napproval: pending\napproved_at: 2026-12-01\n---\nx",
    "---\napproval: yes\napproved_at: 2026-12-01\n---\nx",
    "# Doc\n",
  ]) {
    assert.deepEqual(partDocument(text).approval, { approved: false }, JSON.stringify(text));
  }
});

test("partDocument: a block that is not YAML is cut off and gives no approval; an unclosed block is all body", () => {
  assert.deepEqual(partDocument("---\nkind: [a\n---\nbody"), { approval: { approved: false }, body: "body" });
  assert.deepEqual(partDocument("---\napproval: approved\napproved_at: 2026-12-01\n# Doc\n"), {
    approval: { approved: false },
    body: "---\napproval: approved\napproved_at: 2026-12-01\n# Doc\n",
  });
});

test("isDay: real days only", () => {
  assert.equal(isDay("2026-12-01"), true);
  assert.equal(isDay("2024-02-29"), true);
  assert.equal(isDay("2100-02-29"), false);
  assert.equal(isDay("2000-02-29"), true);
  assert.equal(isDay("2026-00-10"), false);
  assert.equal(isDay("2026-4-1"), false);
});
