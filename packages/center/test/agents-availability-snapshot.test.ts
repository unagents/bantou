/**
 * listAgents / agentAvailability と、GraphQL の agents の行の形（models・recommendedModelId・catalog*）の固定（AP8-S4 の 1）。
 * 実行 file の有無・版が古い・SDK が無い・使える の組で、registry の作り方を変えても返りが変わらない事を見る。
 */
import { test, afterEach } from "node:test";
import { agentAvailability, listAgents, setClaudeCheck, setProbeForTest } from "../src/agents/registry.js";
import { catalogFor } from "../src/agent-catalogs.js";
import { expectGolden } from "./helpers/golden.js";

const rows = () =>
  listAgents().map((a) => {
    const cat = catalogFor(a.id);
    return { ...a, models: (cat?.models ?? []).map((m) => ({ id: m.id, label: m.label })), recommendedModelId: cat?.recommendedModelId ?? null, catalogAvailable: cat !== null, catalogReason: cat ? null : "モデルの一覧を用意できない（選べない）" };
  });

afterEach(() => setClaudeCheck(null));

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
