import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { credentialHelp, credentialValue, inheritedNotes, pastedOverBrowserNote, sessionsAfterLogin } from "../composables/agentLoginStep";

const session = (name: string, more: object = {}) =>
  ({ name, state: "connected", agentId: "a1", sleeping: false, inputLocked: false, activity: "idle", background: null, remote: null, ...more }) as any;

describe("the login step (A.8・A.9)", () => {
  test("what to paste; codex says the API key is billed", () => {
    assert.match(credentialHelp("claude").join(), /claude setup-token で作った長期の token/);
    assert.match(credentialHelp("codex").join(), /API key.*access token.*API の課金.*1 回だけ短い問い合わせで確かめ/);
  });
  test("white space in a pasted value is dropped", () => {
    assert.equal(credentialValue(" sk-ab\n cd\t"), "sk-abcd");
  });
  test("only an agent on the terminal's login is told that its own is made; codex: the conversations and the running sessions", () => {
    assert.deepEqual(inheritedNotes({ kind: "claude", loginHome: "OWN" }), []);
    assert.deepEqual(inheritedNotes({ kind: "claude", loginHome: "TERMINAL" }), ["このエージェント専用のログインを作る。端末で使っている claude・codex のログインは変わらない"]);
    const codex = inheritedNotes({ kind: "codex", loginHome: "TERMINAL" }, ["x", "y"]);
    assert.equal(codex.length, 3);
    assert.match(codex[1]!, /過去の会話は写して引き継ぐ/);
    assert.match(codex[2]!, /先にスリープさせる（今: x、y）/);
  });
  test("after a login: only a running session with nothing going on may be started again", () => {
    const r = sessionsAfterLogin([
      session("idle"),
      session("working", { activity: "working" }),
      session("asks", { activity: "needs-input" }),
      session("background", { background: { subagents: 0, tasks: 1 } }),
      session("remote", { remote: { running: 1, waitingReply: 0 } }),
      session("starting", { state: "starting", inputLocked: true }),
      session("asleep", { sleeping: true }),
      session("stopped", { state: "stopped" }),
      session("other", { agentId: "a2" }),
    ], "a1");
    assert.deepEqual(r.now.map((s) => s.name), ["idle"]);
    assert.deepEqual(r.later.map((s) => s.name), ["working", "asks", "background", "remote", "starting"]);
  });
  test("a token over claude's browser login", () => {
    assert.ok(pastedOverBrowserNote({ kind: "claude", loginMethod: "BROWSER" }));
    assert.equal(pastedOverBrowserNote({ kind: "claude", loginMethod: "TOKEN" }), null);
    assert.equal(pastedOverBrowserNote({ kind: "codex", loginMethod: "BROWSER" }), null);
  });
});
