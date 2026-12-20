import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { listIsWhole, listNotice, unreachableLabel } from "../api/session-list-notice";

/** What the center sends (packages/center/src/sessions.ts, `recordsProblem`): the file and why. */
const RAW = (file: string) => `session の記録を読めていない（直して center を起動し直す）: 状態ファイルを読めない: /Users/x/.bantou/center/${file} JSON として不正`;

describe("the session list that is not whole", () => {
  test("only a list without a reason says that a session is gone", () => {
    assert.equal(listIsWhole({ reachable: true, reason: null }), true);
    assert.equal(listIsWhole({ reachable: true, reason: RAW("agent-sessions.json") }), false);
    assert.equal(listIsWhole({ reachable: false, reason: RAW("sessions.json") }), false);
    assert.equal(listIsWhole({ reachable: false, reason: null }), false);
  });
  test("agent-sessions.json cannot be read: which sessions and what to do; the file is only in the detail", () => {
    const n = listNotice({ reachable: true, reason: RAW("agent-sessions.json") })!;
    assert.match(n.text, /Claude 以外のセッションの記録を読めません.*起動し直してください/);
    assert.doesNotMatch(n.text, /json|\/Users|状態ファイル/);
    assert.equal(n.detail, RAW("agent-sessions.json"));
  });
  test("sessions.json cannot be read: the center did answer, so not 「つながらない」", () => {
    const l = { reachable: false, reason: RAW("sessions.json") };
    assert.match(listNotice(l)!.text, /セッションの記録を読めない.*起動し直してください/);
    assert.equal(unreachableLabel(l.reason), "記録を読めない");
  });
  test("the center cannot be asked: as before; a reason this screen does not know is told too; no reason, no line", () => {
    assert.equal(listNotice({ reachable: false, reason: "つながらない: Failed to fetch" }), null);
    assert.equal(unreachableLabel("center down"), "つながらない");
    assert.equal(unreachableLabel(null), "つながらない");
    assert.match(listNotice({ reachable: true, reason: "別の理由" })!.text, /一覧に出ていないセッション/);
    assert.equal(listNotice({ reachable: true, reason: null }), null);
  });
  test("the center's records are known by how its sentence starts (held to its source)", () => {
    const src = readFileSync(new URL("../../center/src/sessions.ts", import.meta.url), "utf8");
    const start = /reason: `([^`$]+)\$\{why\}`, all:/.exec(src)?.[1];
    assert.ok(start, "recordsProblem's sentence is in packages/center/src/sessions.ts");
    assert.equal(unreachableLabel(`${start}x`), "記録を読めない");
  });
});
