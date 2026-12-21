import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { CatalogPlugin } from "../../src/contract/index.ts";
import { type Http, noCredentials, type InstallOptions } from "../../src/distribution/index.ts";

export const TARGET = "linux-x64-gnu";

function header(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.fill(" ", 148, 156);
  h.write("0", 156);
  h.write("ustar\0", 257); h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
export function tgz(entries: { name: string; data: string }[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const d = Buffer.from(e.data);
    parts.push(header(e.name, d.length), d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

export function pack(version: string, extra: { name: string; data: string }[] = []): Buffer {
  const m = {
    manifestVersion: 1, pluginId: "demo", version, contractVersion: "1.0.0", targets: [TARGET],
    runtimes: [{ name: "node", range: ">=22" }], entrypoint: { path: "dist/index.js", kind: "node-module" },
    capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
    models: { models: [{ id: "m1", label: "M1" }], defaultModelId: "m1" },
    settings: { schemaVersion: 1, fields: [] },
  };
  return tgz([
    { name: "package/bantou-plugin.json", data: JSON.stringify(m) },
    { name: "package/dist/index.js", data: `export const v = "${version}"\n` },
    ...extra,
  ]);
}

export function entry(version: string, bytes: Buffer): CatalogPlugin {
  return {
    pluginId: "demo", enabled: true, source: { type: "npm", registry: "npmjs", package: "@bantou/demo" }, pluginVersion: version, contractVersion: "1.0.0",
    artifacts: [{ target: TARGET, artifactId: `bantou-demo-${version}.tgz`, sha256: createHash("sha256").update(bytes).digest("hex") }],
    execution: { modes: ["worker"], startupTimeoutMs: 1000, settings: { schemaVersion: 1, values: {} } } as never,
  };
}

/** 版ごとの npm registry の fake。tarball の取得ごとに counterFile へ 1 行追記する。 */
export function world(versions: Record<string, Buffer>, o: { counterFile?: string; delayMs?: number; fail?: (version: string) => boolean } = {}): InstallOptions {
  const http: Http = async (req) => {
    const u = new URL(req.url);
    if (u.pathname === "/@bantou%2fdemo") {
      const vs: Record<string, unknown> = {};
      for (const [v, b] of Object.entries(versions)) {
        vs[v] = { name: "@bantou/demo", version: v, dist: { tarball: `https://registry.npmjs.org/@bantou/demo/-/bantou-demo-${v}.tgz`, integrity: `sha512-${createHash("sha512").update(b).digest("base64")}` } };
      }
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ versions: vs })) };
    }
    const m = /bantou-demo-(.+)\.tgz$/.exec(u.pathname);
    if (m && versions[m[1]!]) {
      if (o.counterFile) appendFileSync(o.counterFile, `${m[1]}\n`);
      if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
      if (o.fail?.(m[1]!)) return { status: 500, headers: {}, body: new Uint8Array() };
      return { status: 200, headers: {}, body: versions[m[1]!]! };
    }
    return { status: 404, headers: {}, body: new Uint8Array() };
  };
  return { http, credentials: noCredentials };
}
