import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { type Http, type HttpRequest, noCredentials, type InstallOptions } from "../../src/distribution/index.ts";

export const TARGET = "linux-x64-gnu";
export const LIST_URL = "https://dist.example.com/demo/versions.json";

export type E = { name: string; data?: string | Buffer; type?: string; link?: string; mode?: number };
function header(e: E, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(e.name, 0, 100, "utf8");
  h.write((e.mode ?? 0o644).toString(8).padStart(7, "0") + "\0", 100);
  h.write("0000000\0", 108); h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.fill(" ", 148, 156);
  h.write(e.type ?? "0", 156);
  if (e.link) h.write(e.link, 157, 100);
  h.write("ustar\0", 257); h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
export function tar(entries: E[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const d = Buffer.from(e.data ?? "");
    parts.push(header(e, d.length), d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
export const tgz = (entries: E[]): Buffer => gzipSync(tar(entries));

export const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");

export const manifest = (pluginId: string, version: string, over: Record<string, unknown> = {}) => ({
  manifestVersion: 1, pluginId, version, contractVersion: "1.0.0", targets: [TARGET],
  runtimes: [{ name: "node", range: ">=22" }], entrypoint: { path: `${pluginId}/index.js`, kind: "esm" },
  capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
  models: { models: [{ id: "m1", label: "M1" }], defaultModelId: "m1" },
  settings: { schemaVersion: 1, fields: [] }, ...over,
});

/** 1 配布物 = 複数の pluginId（索引 + manifest + 入口）。 */
export function dist(version: string, ids: string[] = ["alpha", "beta"], o: { manifestOver?: Record<string, Record<string, unknown>>; index?: unknown; extra?: E[]; noIndex?: boolean } = {}): Buffer {
  const index = o.index ?? { schemaVersion: 1, plugins: ids.map((id) => ({ pluginId: id, manifest: `${id}/bantou-plugin.json` })) };
  return tgz([
    ...(o.noIndex ? [] : [{ name: "package/bantou-distribution.json", data: JSON.stringify(index) }]),
    ...ids.flatMap((id) => [
      { name: `package/${id}/bantou-plugin.json`, data: JSON.stringify(manifest(id, version, o.manifestOver?.[id])) },
      { name: `package/${id}/index.js`, data: `export const v = "${version}"\n` },
    ]),
    ...(o.extra ?? []),
  ]);
}

export type Spec = { version: string; ids?: string[]; bytes: Buffer; ref?: string; sha256?: string };
/** 偽の HTTPS: 版一覧 + アーカイブ。archive の取得ごとに counterFile へ 1 行。 */
export function world(specs: Spec[], o: { counterFile?: string; delayMs?: number; failArchives?: boolean; listBody?: unknown; calls?: HttpRequest[] } = {}): InstallOptions {
  const files = new Map<string, Buffer>();
  const versions = specs.map((s) => {
    const ref = s.ref ?? `archives/demo-${s.version}.tar.gz`;
    if (!/^[a-z]+:/.test(ref)) files.set(new URL(ref, LIST_URL).href, s.bytes); else files.set(new URL(ref).href, s.bytes);
    return { version: s.version, pluginIds: s.ids ?? ["alpha", "beta"], archives: [{ target: TARGET, ref, sha256: s.sha256 ?? sha(s.bytes) }] };
  });
  const http: Http = async (req) => {
    o.calls?.push(req);
    if (req.url === LIST_URL) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(o.listBody ?? { schemaVersion: 1, versions })) };
    const b = files.get(req.url);
    if (b) {
      if (o.counterFile) appendFileSync(o.counterFile, `${req.url}\n`);
      if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
      if (o.failArchives) return { status: 500, headers: {}, body: new Uint8Array() };
      return { status: 200, headers: {}, body: b };
    }
    return { status: 404, headers: {}, body: new Uint8Array() };
  };
  return { http, credentials: noCredentials };
}

export function entry(pluginId: string, version: string, bytes: Buffer, ref = `archives/demo-${version}.tar.gz`) {
  return {
    pluginId, enabled: true, source: { type: "versions-list" as const, url: LIST_URL }, pluginVersion: version, contractVersion: "1.0.0",
    artifacts: [{ target: TARGET, archive: ref, sha256: sha(bytes) }],
    execution: { modes: ["worker"], startupTimeoutMs: 1000, settings: { schemaVersion: 1, values: {} } } as never,
  };
}
