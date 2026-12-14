import assert from "node:assert/strict";
import { test } from "node:test";
import { STATUS_CLASS, statusClassOf } from "../api/status-class";

test("todo grey, plan indigo, doing amber, done green: the colours the tile has always had", () => {
  assert.equal(STATUS_CLASS.todo, "border-cork-border text-cork-muted");
  assert.equal(STATUS_CLASS.plan, "border-cork-accent text-cork-accent-hover");
  assert.equal(STATUS_CLASS.doing, "border-cork-warning-text text-cork-warning-text");
  assert.equal(STATUS_CLASS.done, "border-cork-success-text text-cork-success-text");
  for (const w of ["todo", "plan", "doing", "done"]) assert.equal(statusClassOf(w), STATUS_CLASS[w as "todo"]);
});

test("draft, archived, an unknown word and no word look like todo (quiet)", () => {
  for (const w of ["draft", "archived", "something_new", "", null, undefined, "toString", "constructor"]) assert.equal(statusClassOf(w), STATUS_CLASS.todo, String(w));
});
