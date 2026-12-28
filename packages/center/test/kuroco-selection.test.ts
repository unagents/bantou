import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveKurocoSelection, type RegisteredKurocoAgent } from "../src/kuroco-selection.ts";

const registered: RegisteredKurocoAgent[] = [
  { agentName: "claude", models: [{ key: "opus", value: "m-1" }, { key: "best", value: "m-1" }, { key: "fast", value: "m-2" }], defaultModel: "fast" },
  { agentName: "jai-agent", models: [{ key: "std", value: "j-1" }], defaultModel: "std" },
];

describe("resolveKurocoSelection（Issue #135: 明示の登録 agent 名・model の key）", () => {
  it("明示選択: 登録名と key がそのまま返る", () => {
    assert.deepEqual(resolveKurocoSelection({ agent: "jai-agent", modelKey: "std" }, registered), { ok: true, agent: "jai-agent", modelKey: "std" });
    assert.deepEqual(resolveKurocoSelection({ agent: "claude", modelKey: "opus" }, registered), { ok: true, agent: "claude", modelKey: "opus" });
  });

  it("同名 legacy: 選択が無ければ、同じ名前の登録が在っても採用しない（undefined）", () => {
    assert.equal(resolveKurocoSelection(undefined, registered), undefined);
    assert.equal(resolveKurocoSelection(undefined, []), undefined);
  });

  it("alias 同 value: 同じ value の key が複数在っても、選んだ key のまま（value から逆引きしない）", () => {
    assert.deepEqual(resolveKurocoSelection({ agent: "claude", modelKey: "opus" }, registered), { ok: true, agent: "claude", modelKey: "opus" });
    assert.deepEqual(resolveKurocoSelection({ agent: "claude", modelKey: "best" }, registered), { ok: true, agent: "claude", modelKey: "best" });
    const byValue = resolveKurocoSelection({ agent: "claude", modelKey: "m-1" }, registered);
    assert.equal(byValue?.ok, false);
  });

  it("unknown 名: 未登録・空・大文字小文字違い・登録 0 件は断る（旧い道へ落とさない）", () => {
    for (const agent of ["codex", "", "Claude", "claude ", "__proto__", "constructor"]) {
      const r = resolveKurocoSelection({ agent }, registered);
      assert.equal(r?.ok, false, agent);
    }
    const none = resolveKurocoSelection({ agent: "claude" }, []);
    assert.equal(none?.ok, false);
    if (none && !none.ok) assert.match(none.error, /登録されていない/);
  });

  it("unknown key: その agent に無い key・空・別の agent の key は断る", () => {
    for (const modelKey of ["nope", "", "std", "Opus"]) {
      const r = resolveKurocoSelection({ agent: "claude", modelKey }, registered);
      assert.equal(r?.ok, false, modelKey);
    }
  });

  it("default: key の省略時はその agent の defaultModel。一覧に無い既定・空の既定は断る", () => {
    assert.deepEqual(resolveKurocoSelection({ agent: "claude" }, registered), { ok: true, agent: "claude", modelKey: "fast" });
    assert.deepEqual(resolveKurocoSelection({ agent: "jai-agent" }, registered), { ok: true, agent: "jai-agent", modelKey: "std" });
    const broken = resolveKurocoSelection({ agent: "x" }, [{ agentName: "x", models: [{ key: "a", value: "v" }], defaultModel: "gone" }]);
    assert.equal(broken?.ok, false);
    const empty = resolveKurocoSelection({ agent: "x" }, [{ agentName: "x", models: [], defaultModel: "" }]);
    assert.equal(empty?.ok, false);
  });

  it("登録に同じ名前が複数在る時は断る", () => {
    const dup = resolveKurocoSelection({ agent: "x" }, [{ agentName: "x", models: [{ key: "a", value: 1 }], defaultModel: "a" }, { agentName: "x", models: [{ key: "a", value: 1 }], defaultModel: "a" }]);
    assert.equal(dup?.ok, false);
  });
});
