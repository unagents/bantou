// 【仮定】pluginId つきの PrepareRequest・InspectedSource・PluginInfo の形は Kuroco 仕様 §2 に無い／仮定（kuroco-port.ts 参照）。確定時に直す。
// Kuroco の口（KurocoPort）の偽の実装。Kuroco の受入前の test 用。
// 配布物は「版 → { bytes, bad }」。bytes は pack() が作る JSON の Buffer（info の元）。bad は検証に落ちる版。
import { createHash } from "node:crypto";
import { KurocoError, type KurocoPort, type PluginInfo } from "../src/kuroco-port.ts";

export const TARGET = "linux-x64-gnu";
export type PackOpt = { targets?: string[]; fields?: unknown[]; schemaVersion?: number; pluginId?: string };
export const pack = (version: string, po: PackOpt = {}): Buffer => Buffer.from(JSON.stringify({ version, ...po }));
export const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
export type Reg = Record<string, { bytes: Buffer; bad?: boolean }>;
export const SRC = { type: "https", url: "https://example.test/demo/versions.json" } as const;

export function fakeKuroco(vs: Reg, down = { v: false }, log: { inspect: number; prepare: Array<{ version: string; expectedDigest?: string; keys: string[] }> } = { inspect: 0, prepare: [] }): KurocoPort & { log: typeof log } {
  return {
    log,
    async inspectSource() {
      if (down.v) throw new KurocoError("network", "offline");
      log.inspect++;
      return { versions: Object.keys(vs).map((version) => ({ pluginId: "demo", version })) };
    },
    async preparePlugin(req) {
      log.prepare.push({ version: req.version, ...(req.expectedDigest ? { expectedDigest: req.expectedDigest } : {}), keys: Object.keys(req).sort() });
      if (down.v) throw new KurocoError("network", "offline");
      const x = vs[req.version];
      if (!x) throw new KurocoError("not-found", `版 ${req.version} が無い`);
      if (x.bad) throw new KurocoError("integrity", "ダイジェストが合わない");
      const po = JSON.parse(x.bytes.toString()) as PackOpt;
      if (req.expectedDigest && req.expectedDigest !== sha(x.bytes)) throw new KurocoError("integrity", "期待のダイジェストと違う");
      const info: PluginInfo = {
        pluginId: po.pluginId ?? "demo", version: req.version, contractVersion: "1.0.0",
        artifacts: (po.targets ?? [TARGET]).map((target) => ({ target, artifactId: `bantou-demo-${req.version}.tgz`, sha256: sha(x.bytes) })),
        capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
        models: { models: [{ id: "m1", label: "Model One" }, { id: "m2", label: "Model Two" }], defaultModelId: "m2" },
        settings: { schemaVersion: (po.schemaVersion ?? 1) as 1, fields: (po.fields ?? [{ key: "effort", type: "enum", default: "mid", values: ["low", "mid", "high"] }, { key: "verbose", type: "boolean", default: false }]) as never },
      };
      return { info, ref: { ref: `${info.pluginId}@${req.version}` } };
    },
    listModels() { return { models: [], defaultModelId: "" }; },
  };
}
