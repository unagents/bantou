import assert from "node:assert/strict";
import { test } from "node:test";
import { agentDeletedNotice, createErrorText, createRefusalText, modelSaveErrorText, sessionModelLine } from "../api/session-model-text";
import { S_SESSIONS_CHANGED, S_SESSIONS_CHANGED_NO_CAUSE } from "../api/graphql-docs";

test("a refusal is told in a plain sentence for each of the three codes, never the raw center text", () => {
  for (const code of ["unknown_model", "wrong_plugin", "unknown_agent"]) {
    const t = createRefusalText(Object.assign(new Error("raw center text"), { agentCode: code }));
    assert.ok(!t.includes("raw") && t.includes("選び直してください"), code);
  }
  assert.equal(createRefusalText(new Error("boom")), "boom");
});

test("the model line says whose choice it is and when it is not selectable now", () => {
  assert.equal(sessionModelLine({}), null);
  assert.deepEqual(sessionModelLine({ modelId: "m", modelLabel: "Model M", modelListed: true, modelSource: "DEFAULT" }), { text: "Model M（既定）", unlisted: false });
  assert.deepEqual(sessionModelLine({ modelId: "m", modelLabel: null, modelListed: false, modelSource: "OVERRIDE" }), { text: "m（このセッションだけの指定）。今は選べません", unlisted: true });
});

test("the automatic-move notice", () => {
  assert.equal(agentDeletedNotice("s1", "Codex", "gpt-5"), "エージェントを外したので、s1 のエージェントを Codex（gpt-5）に替えました");
});

test("the stream document asks for cause, and has an older one without it", () => {
  assert.ok(S_SESSIONS_CHANGED.includes("cause") && !S_SESSIONS_CHANGED_NO_CAUSE.includes("cause"));
});

test("a lost connection is told as not known, in Japanese; the center's refusal stays its own sentence", () => {
  const cut = new Error("つながらない: Failed to fetch");
  for (const t of [createErrorText(cut), modelSaveErrorText(cut)]) {
    assert.match(t, /分かりません/);
    assert.doesNotMatch(t, /Failed|fetch/);
  }
  const refused = Object.assign(new Error("raw"), { agentCode: "unknown_model", code: "OPERATION_FAILED" });
  assert.equal(createErrorText(refused), createRefusalText(refused));
  assert.equal(modelSaveErrorText(refused), createRefusalText(refused));
});

test("a create refused for an unlisted default model shows the center's sentence (agent settings / choose at create)", () => {
  const msg = "モデル m は今の claude の一覧に無いので起動しない。エージェントの設定で既定のモデルを選び直すか、作る時にモデルを選ぶ";
  const e = Object.assign(new Error(msg), { agentCode: "unknown_model", code: "OPERATION_FAILED" });
  assert.equal(createErrorText(e), msg);
});
