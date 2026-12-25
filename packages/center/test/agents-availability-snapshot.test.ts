/**
 * listAgents / agentAvailability と、GraphQL の agents の行の形（models・recommendedModelId・catalog*）の固定（AP8-S4 の 1）。
 * 実行 file の有無・版が古い・SDK が無い・使える の組で、registry の作り方を変えても返りが変わらない事を見る。
 *
 * golden は develop（d89a2074）の code で取った物（capturedFrom = golden/agents/availability.captured.json）。
 * 取り直し: develop の checkout にこの test を写し、BANTOU_UPDATE_GOLDEN=1 で `bun test test/agents-availability-snapshot.test.ts` を流して、この版の golden と diff する。
 */
import { test, beforeEach, afterEach } from "node:test";
import { agentAvailability, listAgents, resetProbesForTest, setClaudeCheck, setProbeForTest } from "../src/agents/registry.js";
import { catalogFor, setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { claudeModelChoices } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { expectGolden } from "./helpers/golden.js";

const rows = () =>
  listAgents().map((a) => {
    const cat = catalogFor(a.id);
    // query.ts の agents と同じ造り（claude は版つきの実 ID だけを出す。#160）
    const shown = cat ? (a.id === "claude" ? claudeModelChoices(cat) : { models: cat.models, recommendedModelId: cat.recommendedModelId as string | null }) : null;
    return { ...a, models: (shown?.models ?? []).map((m) => ({ id: m.id, label: m.label })), recommendedModelId: shown?.recommendedModelId ?? null, catalogAvailable: cat !== null, catalogReason: cat ? null : "モデルの一覧を用意できない（選べない）" };
  });

// 他の file と同じ process で流しても落ちない様、状態（確かめの控え・claude の確かめ元）を test の頭で戻す
// JAI の一覧は置き場の models.json から読む（#112）。この host に SDK が在っても golden が変わらない様、無い物として固定する
beforeEach(() => { resetProbesForTest(); setClaudeCheck(null); setJaiModelsReaderForTest(() => null); });
afterEach(() => { setClaudeCheck(null); resetProbesForTest(); setJaiModelsReaderForTest(null); });

const SCENARIOS: Record<string, () => void> = {
  "all-ok": () => {
    setClaudeCheck(null);
    setProbeForTest("codex", { ok: true, path: "/x/codex", source: "PATH" });
    setProbeForTest("jai", { ok: true, path: "/x/jai.node", source: "placed" });
  },
  "claude-missing": () => {
    setClaudeCheck(() => "claude の実行 file が見つからない: claude");
    setProbeForTest("codex", { ok: true, path: "/x/codex", source: "PATH" });
    setProbeForTest("jai", { ok: true, path: "/x/jai.node", source: "placed" });
  },
  "codex-missing": () => {
    setProbeForTest("codex", { ok: false, reason: "codex の実行 file が見つからない" });
    setProbeForTest("jai", { ok: true, path: "/x/jai.node", source: "placed" });
  },
  "codex-too-old": () => {
    setProbeForTest("codex", { ok: false, reason: "codex の版が古い（0.1.0 < 0.100.0）" });
    setProbeForTest("jai", { ok: true, path: "/x/jai.node", source: "placed" });
  },
  "jai-no-sdk": () => {
    setProbeForTest("codex", { ok: true, path: "/x/codex", source: "PATH" });
    setProbeForTest("jai", { ok: false, reason: "JAI の SDK が見つからない" });
  },
};

test("agents の返りの固定（組ごと）", () => {
  const out: Record<string, unknown> = {};
  for (const [name, set] of Object.entries(SCENARIOS)) {
    set();
    out[name] = { rows: rows(), unknown: agentAvailability("nope") };
  }
  expectGolden("agents/availability.json", JSON.stringify(out, null, 2));
});
