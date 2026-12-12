// npm pack した bantou-web の tgz を空の dir に入れ、bin で起こして画面が出るかを確かめる。
// 走らせ方: packages/web で `npm run test:pack`（先に build する。--no-build で今の .output を使う）。
// repo の中の test は symlink の在る .output を起こすので、tgz に入らない物（symlink 等）による壊れはこれでしか見えない。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AUD, PROXY_KEY, goodClaims, makeKey, sign, startJwks, TEAM } from "../test/server/utils/guard/helpers";

const pkg = fileURLToPath(new URL("..", import.meta.url));
const work = join(pkg, ".pack-check.test-tmp");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function nuxtBin(): string {
  const pj = createRequire(import.meta.url).resolve("nuxt/package.json");
  const bin = (JSON.parse(readFileSync(pj, "utf8")) as { bin: Record<string, string> }).bin.nuxt;
  return resolve(dirname(pj), bin);
}

function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });
}

async function main() {
  if (!process.argv.includes("--no-build")) execFileSync(process.execPath, [nuxtBin(), "build"], { cwd: pkg, stdio: "inherit" });
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, "install"), { recursive: true });
  const key = makeKey("pack-kid");
  const jwks = await startJwks([key]);
  let child: ReturnType<typeof spawn> | undefined;
  let log = "";
  try {
    const out = execFileSync(npm, ["pack", "--ignore-scripts", "--json", "--pack-destination", work], { cwd: pkg, encoding: "utf8" });
    const tgz = join(work, (JSON.parse(out) as { filename: string }[])[0]!.filename);
    const inst = join(work, "install");
    writeFileSync(join(inst, "package.json"), JSON.stringify({ name: "pack-check", private: true }));
    execFileSync(npm, ["install", "--no-audit", "--no-fund", "--ignore-scripts", tgz], { cwd: inst, stdio: "pipe" });
    const port = await freePort();
    const cfg = join(work, "config.json");
    writeFileSync(
      cfg,
      JSON.stringify({
        center: { url: "http://127.0.0.1:9/mcp", token: "pack-check-center-token-0123456789" },
        listen: { host: "127.0.0.1", port },
        guard: { team: TEAM, aud: AUD, allowedEmails: ["alice@example.test"], proxyKey: PROXY_KEY, certsUrl: jwks.url },
      }),
      { mode: 0o600 },
    );
    const bin = join(inst, "node_modules", "bantou-web", "bin", "bantou-web.mjs");
    child = spawn(process.execPath, [bin, "--config", cfg], { cwd: inst, stdio: "pipe", env: { PATH: process.env.PATH ?? "" } });
    child.stdout?.on("data", (d) => (log += d));
    child.stderr?.on("data", (d) => (log += d));
    const base = `http://127.0.0.1:${port}`;
    const headers = { "x-bantou-proxy-key": PROXY_KEY, "cf-access-jwt-assertion": sign(key, goodClaims()) };
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      try {
        await fetch(base + "/api/me");
        up = true;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.ok(up, `server が起きない:\n${log}`);

    const root = await fetch(base + "/", { headers });
    const html = await root.text();
    assert.equal(root.status, 200, `/ が ${root.status}:\n${log}`);
    assert.match(root.headers.get("content-type") ?? "", /text\/html/);
    const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/_nuxt\/[^"]+)"/g)].map((m) => m[1]!))];
    assert.ok(assets.length > 0, "HTML が /_nuxt/ の asset を指さない");
    for (const a of assets) assert.equal((await fetch(base + a, { headers })).status, 200, `${a} が 200 でない`);
    const s = await fetch(base + "/s/alpha", { headers });
    assert.equal(s.status, 200, `/s/alpha が ${s.status}`);
    assert.match(await s.text(), /\/_nuxt\//);
    assert.doesNotMatch(log, /ERR_MODULE_NOT_FOUND/, `server の log に ERR_MODULE_NOT_FOUND:\n${log}`);
    // tgz の中: symlink 0、*.map 0、LICENSE が在る
    const listing = execFileSync("tar", ["-tvzf", tgz], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").filter(Boolean);
    const links = listing.filter((l) => l.startsWith("l"));
    assert.equal(links.length, 0, `tgz に symlink が在る:\n${links.join("\n")}`);
    const names = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").filter(Boolean);
    const maps = names.filter((n) => n.endsWith(".map"));
    assert.equal(maps.length, 0, `tgz に .map が在る: ${maps.slice(0, 5).join(", ")}`);
    assert.ok(names.includes("package/LICENSE"), "tgz に LICENSE が無い");

    console.log(`pack-check: ok（tgz の symlink 0・.map 0・LICENSE 在り、/ と /s/alpha 200、asset ${assets.length} 件 200）`);
  } finally {
    if (child?.pid !== undefined) {
      const exited = new Promise((r) => child!.once("exit", r));
      if (child.exitCode === null && child.signalCode === null) {
        process.kill(child.pid, "SIGTERM");
        await exited;
      }
    }
    await jwks.close();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
