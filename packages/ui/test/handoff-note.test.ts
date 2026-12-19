// The notice shown when the agent kind changes (SessionAgentField): who prepares the handoff depends on the session state.
import { expect, test } from "bun:test";
import { handoffNoteOf, KIND_CHANGE_CONFIRM } from "../composables/namedAgents";

test("sleeping session: the handoff written when it went to sleep (or the center's substitute) is handed over", () => {
  const t = handoffNoteOf({ sleeping: true, state: "stopped" });
  expect(t).toContain("眠る時に書いた引継ぎ");
  expect(t).toContain("center が履歴から作った代替");
});

test("stopped / error session: the center prepares a substitute handoff (not written by the agent)", () => {
  for (const state of ["stopped", "error"]) {
    const t = handoffNoteOf({ sleeping: false, state });
    expect(t).toContain("center が直近の履歴から代替の引継ぎを作り");
    expect(t).toContain("agent が書いた物ではない");
    expect(t).toContain("眠りの状態になり");
  }
});

test("running session (the switch is refused elsewhere) and no row: no handoff notice", () => {
  expect(handoffNoteOf({ sleeping: false, state: "connected" })).toBeNull();
  expect(handoffNoteOf(undefined)).toBeNull();
});

test("the confirmation says the text is not carried over and a handoff is handed over", () => {
  expect(KIND_CHANGE_CONFIRM).toContain("会話の文章は引き継がれず");
  expect(KIND_CHANGE_CONFIRM).toContain("引継ぎは渡る");
});
