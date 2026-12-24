// UI・GraphQL・worker の契約の一致: center の test/session-model-center.test.ts の MODEL_CASES と同じ表を、plugin の catalog・選択の部品に通す。
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSelection } from "@agent-hand/bantou-agent-bridge/runtime/catalog";
import { claudeCatalog } from "../../src/plugins/claude/catalog.ts";
import { codexCatalog } from "../../src/plugins/codex/catalog.ts";

const CASES: { kind: string; id: string; outcome: "ok" | "unknown_model" | "wrong_plugin" }[] = [
  { kind: "claude", id: "opus", outcome: "ok" },
  { kind: "claude", id: "gpt-6.3-astra", outcome: "wrong_plugin" },
  { kind: "claude", id: "nope", outcome: "unknown_model" },
  { kind: "codex", id: "gpt-6.3-astra", outcome: "ok" },
  { kind: "codex", id: "sonnet", outcome: "wrong_plugin" },
  { kind: "codex", id: "nope", outcome: "unknown_model" },
];
const CATS = { claude: claudeCatalog, codex: codexCatalog } as const;

test("共通の表: 選択の部品の結果が center の session の結果と同じ（別の種類の一覧に在れば wrong_plugin、どこにも無ければ unknown_model）", () => {
  for (const c of CASES) {
    const cat = CATS[c.kind as keyof typeof CATS];
    const other = (Object.keys(CATS) as (keyof typeof CATS)[]).filter((k) => k !== c.kind).some((k) => CATS[k].models.some((m) => m.id === c.id));
    let got: string;
    try {
      resolveSelection({ id: c.kind, catalog: cat }, c.kind, c.id);
      got = "ok";
    } catch (e) {
      got = (e as { code: string }).code;
      if (got === "unknown_model" && other) got = "wrong_plugin"; // 種類をまたぐ判定は center の層（session-model.ts）が行う
    }
    assert.equal(got, c.outcome, `${c.kind}:${c.id}`);
  }
});
