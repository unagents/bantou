// The notice shown when the agent kind changes (SessionAgentField): who prepares the handoff depends on the session state.
import assert from "node:assert/strict";
import { test } from "node:test";
import { handoffNoteOf, KIND_CHANGE_CONFIRM } from "../composables/namedAgents";

test("sleeping session: the handoff written when it went to sleep (or the center's substitute) is handed over", () => {
  const t = handoffNoteOf({ sleeping: true, state: "stopped" });
  assert.ok(t?.includes("眠る時に書いた引継ぎ"));
  assert.ok(t?.includes("center が履歴から作った代替"));
});

test("stopped / error session: the center prepares a substitute handoff (not written by the agent)", () => {
  for (const state of ["stopped", "error"]) {
    const t = handoffNoteOf({ sleeping: false, state });
    assert.ok(t?.includes("center が直近の履歴から代替の引継ぎを作り"));
    assert.ok(t?.includes("agent が書いた物ではない"));
    assert.ok(t?.includes("眠りの状態になり"));
  }
});

test("running session (the switch is refused elsewhere) and no row: no handoff notice", () => {
  assert.equal(handoffNoteOf({ sleeping: false, state: "connected" }), null);
  assert.equal(handoffNoteOf(undefined), null);
});

test("the confirmation says the text is not carried over and a handoff is handed over", () => {
  assert.ok(KIND_CHANGE_CONFIRM.includes("会話の文章は引き継がれず"));
  assert.ok(KIND_CHANGE_CONFIRM.includes("引継ぎは渡る"));
});

test("D141: a running session's kind change confirms with the re-launch and the stop of work", async () => {
  const { RUNNING_KIND_CHANGE_CONFIRM, isRunningKindChangeRefusal, runningKindChangeRefusalText } = await import("../composables/namedAgents");
  assert.ok(RUNNING_KIND_CHANGE_CONFIRM.includes("今の会話を引き継いで、新しいエージェントで起動し直す"));
  assert.ok(RUNNING_KIND_CHANGE_CONFIRM.includes("作業中ならその作業は止まる"));
  // an older center's refusal is recognised, and shown as the former text
  assert.equal(isRunningKindChangeRefusal("動いている session の種類は替えられない。先にスリープさせてから替える"), true);
  assert.equal(isRunningKindChangeRefusal("作業中は入れ替えられない"), false);
  assert.ok(runningKindChangeRefusalText("Claude", "Codex").includes("先に session をスリープさせてから替えられる"));
});
