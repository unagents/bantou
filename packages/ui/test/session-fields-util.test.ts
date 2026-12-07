import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphqlError } from "../api/graphql-client";
import {
  M_CREATE_SESSION,
  M_CREATE_SESSION_NO_LOCK,
  M_UPDATE_SESSION,
  M_UPDATE_SESSION_NO_LOCK,
  M_WAKE_SESSION,
  M_WAKE_SESSION_NO_LOCK,
  Q_SESSIONS,
  Q_SESSIONS_NO_LOCK,
  SESSION_FIELDS,
  SESSION_FIELDS_NO_LOCK,
} from "../api/graphql-docs";
import { createLockFieldFallback } from "../api/session-fields-util";
import { terminalAutoRepliesOf } from "../../protocol/src/terminal-auto-reply";

const reject = () => new GraphqlError('Cannot query field "inputLocked" on type "Session".', "GRAPHQL_VALIDATION_FAILED");
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

test("every document that returns a session asks for inputLocked, and has a twin without it", () => {
  for (const [w, wo] of [
    [Q_SESSIONS, Q_SESSIONS_NO_LOCK],
    [M_CREATE_SESSION, M_CREATE_SESSION_NO_LOCK],
    [M_UPDATE_SESSION, M_UPDATE_SESSION_NO_LOCK],
    [M_WAKE_SESSION, M_WAKE_SESSION_NO_LOCK],
  ] as const) {
    assert.ok(w.includes(SESSION_FIELDS) && w.includes("inputLocked"));
    assert.ok(wo.includes(SESSION_FIELDS_NO_LOCK) && !wo.includes("inputLocked"));
    assert.equal(w.replace(" inputLocked", ""), wo);
  }
});

test("asks again without the field only on a validation error, once, and remembers it", async () => {
  const ask = createLockFieldFallback(async () => "center-a");
  const sent: string[] = [];
  const send = async (d: "with" | "without") => {
    sent.push(d);
    if (d === "with") throw reject();
    return "ok";
  };
  assert.equal(await ask(send), "ok");
  assert.deepEqual(sent, ["with", "without"]);
  assert.equal(await ask(send), "ok");
  assert.deepEqual(sent, ["with", "without", "without"]); // not tried with the field again
});

test("a center that was switched to is tried with the field again", async () => {
  let key = "old";
  const ask = createLockFieldFallback(async () => key);
  const sent: string[] = [];
  const send = async (d: "with" | "without") => {
    sent.push(`${key}:${d}`);
    if (key === "old" && d === "with") throw reject();
    return d;
  };
  await ask(send);
  key = "new";
  await ask(send);
  key = "old";
  await ask(send);
  assert.deepEqual(sent, ["old:with", "old:without", "new:with", "old:without"]);
});

test("any other error is thrown as it is and never sent twice (a mutation may have run)", async () => {
  for (const e of [new GraphqlError("down", "OPERATION_FAILED"), new GraphqlError("HTTP 500", undefined, 500), new GraphqlError("つながらない: x"), new Error("boom")]) {
    const ask = createLockFieldFallback(async () => "c");
    let n = 0;
    await assert.rejects(ask(async () => { n++; throw e; }), e);
    assert.equal(n, 1);
    // and nothing was remembered: the next call still tries the field
    const sent: string[] = [];
    await ask(async (d) => { sent.push(d); return 1; });
    assert.deepEqual(sent, ["with"]);
  }
});

test("a failure of the second send is thrown, not sent a third time", async () => {
  const ask = createLockFieldFallback(async () => "c");
  let n = 0;
  await assert.rejects(ask(async (d) => { n++; throw d === "with" ? reject() : new GraphqlError("down", "OPERATION_FAILED"); }), /down/);
  assert.equal(n, 2);
});

test("while input is held only the auto-replies are picked out (what the terminal view sends)", () => {
  const out = (s: string) => String.fromCharCode(...terminalAutoRepliesOf(bytes(s)));
  assert.equal(out("a"), "");
  assert.equal(out("\r"), "");
  assert.equal(out("\x1b"), "");
  assert.equal(out("\x1b\r"), ""); // shift+enter
  assert.equal(out("\x1b[200~hi\x1b[201~"), ""); // a paste
  assert.equal(out("\x1b[?1;2c"), "\x1b[?1;2c"); // DA1
  assert.equal(out("ab\x1b[12;5Rcd"), "\x1b[12;5R");
});

test("修正6: inputLocked を除いて問い直すのは、message に inputLocked が出ている validation error だけ。他の項目の validation error は問い直さない", async () => {
  const other = new GraphqlError('Cannot query field "title" on type "Session". Did you mean "name"?', "GRAPHQL_VALIDATION_FAILED");
  const ask = createLockFieldFallback(async () => "c");
  let n = 0;
  await assert.rejects(ask(async () => { n++; throw other; }), other);
  assert.equal(n, 1);
  // a "Did you mean" tail and a parse error: the real shapes of the center (graphql-yoga: HTTP 200, extensions.code)
  const withHint = new GraphqlError('Cannot query field "inputLocked" on type "Session". Did you mean "sleeping"?', "GRAPHQL_VALIDATION_FAILED");
  const sent: string[] = [];
  await ask(async (d) => { sent.push(d); if (d === "with") throw withHint; return 1; });
  assert.deepEqual(sent, ["with", "without"]);
  assert.ok(!(await import("../api/session-fields-util")).isLockFieldRejection(new GraphqlError("Syntax Error: Expected Name, found <EOF>.", "GRAPHQL_PARSE_FAILED")));
});
