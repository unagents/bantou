import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkMcpAppSandbox } from "../bin/web-config-check.mjs";

// Sandbox の Worker の artifact を作る（bun で動かす。配備はしない）。同じ source・引数・bun の版なら、同じ bytes になる。
//   bun run build:sandbox-worker --url https://<host>:8443/mcp-app-sandbox/index.html --parent-origin https://<host> --zone <zone> [--out <dir>]
const pkg = resolve(import.meta.dirname, "..");
const fail = (m: string): never => {
  console.error(`build:sandbox-worker: ${m}`);
  process.exit(1);
};
const { values } = parseArgs({ options: { url: { type: "string" }, "parent-origin": { type: "string" }, zone: { type: "string" }, name: { type: "string", default: "bantou-mcp-app-sandbox" }, out: { type: "string", default: join(pkg, ".sandbox-worker") } } });
const errors: string[] = [];
const config = checkMcpAppSandbox({ url: values.url, parentOrigin: values["parent-origin"], external: true }, undefined, (m) => void errors.push(m));
if (errors.length > 0 || !config) fail(errors.join("\n"));
const { url, parentOrigin } = config!;
const u = new URL(url);
if (u.protocol !== "https:") fail("url: https だけ");
// route は dir の下の全てを取るので、page だけの dir を求める（root の下に直接置くと Web の path を奪う）
const dir = u.pathname.slice(0, u.pathname.lastIndexOf("/") + 1);
if (dir === "/" || u.pathname.endsWith("/")) fail("url: 専用の dir の下の file を指す（例 /mcp-app-sandbox/index.html）");
if (/^\/(?:api|s|_nuxt|_fonts|cdn-cgi)\//.test(dir)) fail("url: Web か Cloudflare が使う path の下には置けない");
const zone = values.zone ?? "";
if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(zone) || !(u.hostname === zone || u.hostname.endsWith(`.${zone}`))) fail("zone: url の host が属する zone を書く");
if (!/^[a-z0-9-]{1,63}$/.test(values.name)) fail("name: 小文字の英数字と - だけ");

const built = await Bun.build({
  entrypoints: [join(pkg, "sandbox-worker/index.ts")],
  target: "browser",
  format: "esm",
  minify: true,
  loader: { ".html": "text" },
  define: { SANDBOX_URL: JSON.stringify(url), PARENT_ORIGIN: JSON.stringify(parentOrigin) },
});
if (!built.success || built.outputs.length !== 1) fail(`build に失敗した: ${built.logs.join("\n")}`);
const worker = await built.outputs[0]!.text();
const wrangler = {
  name: values.name,
  main: "worker.mjs",
  no_bundle: true,
  find_additional_modules: false,
  compatibility_date: "2026-12-01",
  workers_dev: false,
  preview_urls: false,
  logpush: false,
  observability: { enabled: false },
  send_metrics: false,
  routes: [{ pattern: `https://${u.hostname}${dir}*`, zone_name: zone }],
};
const files = { "worker.mjs": worker, "wrangler.json": `${JSON.stringify(wrangler, null, 2)}\n` };
mkdirSync(values.out, { recursive: true });
const sums = Object.entries(files).map(([name, text]) => {
  writeFileSync(join(values.out, name), text);
  return `${createHash("sha256").update(text).digest("hex")}  ${name}`;
});
writeFileSync(join(values.out, "SHA256SUMS"), `${sums.join("\n")}\n`);
console.log(`${values.out}（bun ${Bun.version}）\n${sums.join("\n")}\nroute: ${wrangler.routes[0]!.pattern}\nAccess の public path override: ${u.pathname}`);
