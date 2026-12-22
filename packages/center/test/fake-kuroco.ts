// Kuroco の口（KurocoPort）の偽の実装。Kuroco の暫定の型（kuroco-port.ts）に合わせる。Kuroco の受入前の test 用。
// 配布物は「版 → { bytes, bad }」。bytes は pack() が作る JSON の Buffer（info の元）。bad は検証に落ちる版。
import { createHash } from "node:crypto";
import { KurocoError, type KurocoPort, type KurocoTarget, type PluginInfo, type PreparedRef, type SettingDef } from "../src/kuroco-port.ts";

export const TARGET: KurocoTarget = { os: "linux", cpu: "x64", libc: "glibc", runtime: "bun" };
export type PackOpt = { targets?: KurocoTarget[]; settings?: Record<string, SettingDef>; contractVersion?: number; pluginId?: string; plugins?: string[]; models?: PluginInfo["models"]; modes?: string[] };
export const pack = (version: string, po: PackOpt = {}): Buffer => Buffer.from(JSON.stringify({ version, ...po }));
export const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
export type Reg = Record<string, { bytes: Buffer; bad?: boolean }>;
export const SRC = { type: "https", url: "https://example.test/demo/versions.json" } as const;

export const DEFAULT_SETTINGS: Record<string, SettingDef> = { effort: { type: "string", default: "mid" }, verbose: { type: "boolean", default: false } };

export function fakeKuroco(vs: Reg, down = { v: false }, log: { inspect: number; prepare: Array<{ version: string; expectedDigest?: string; keys: string[]; source: unknown; target: unknown }> } = { inspect: 0, prepare: [] }): KurocoPort & { log: typeof log } {
  const po = (v: string): PackOpt => JSON.parse(vs[v]!.bytes.toString()) as PackOpt;
  const infoOf = (version: string, id: string, o: PackOpt): PluginInfo => ({
    pluginId: id, version, contractVersion: o.contractVersion ?? 1,
    capabilities: { modes: (o.modes ?? ["interactive", "worker"]).map((m) => ({ id: m, send: true })), resume: false },
    targets: o.targets ?? [TARGET],
    models: o.models ?? [{ id: "m1", displayName: "Model One" }, { id: "m2", displayName: "Model Two", default: true }],
    settings: o.settings ?? DEFAULT_SETTINGS,
  });
  return {
    log,
    async inspectSource(source) {
      if (down.v) throw new KurocoError("fetch", "network", "offline");
      log.inspect++;
      if (!source.versionListUrl) throw new KurocoError("unsupported", "bad-source", "versionListUrl が無い");
      return Object.keys(vs).flatMap((version) => {
        const o = po(version);
        return (o.targets ?? [TARGET]).map((t) => ({ version, target: t, sha256: sha(vs[version]!.bytes), pluginIds: o.plugins ?? [o.pluginId ?? "demo"], archive: `${version}/${t.os}-${t.cpu}${t.libc ? "-" + t.libc : ""}${t.runtime ? "-" + t.runtime : ""}.tar.gz` }));
      });
    },
    async preparePlugin(req) {
      log.prepare.push({ version: req.version, ...(req.expectedDigest ? { expectedDigest: req.expectedDigest } : {}), keys: Object.keys(req).sort(), source: req.source, target: req.target });
      if (down.v) throw new KurocoError("fetch", "network", "offline");
      const x = vs[req.version];
      if (!x) throw new KurocoError("unsupported", "not-found", `版 ${req.version} が無い`);
      if (x.bad) throw new KurocoError("integrity", "integrity", "ダイジェストが合わない");
      const o = po(req.version);
      if (req.expectedDigest && req.expectedDigest !== sha(x.bytes)) throw new KurocoError("integrity", "integrity", "期待のダイジェストと違う");
      const ids = o.plugins ?? [o.pluginId ?? "demo"];
      return { info: { source: req.source, version: req.version, target: req.target, sha256: sha(x.bytes), plugins: ids.map((id) => infoOf(req.version, id, o)) }, ref: { ref: `${req.version}` } as unknown as PreparedRef };
    },
    listModels(_ref, pluginId) { return infoOf("0.0.0", pluginId, {}).models; },
  };
}
