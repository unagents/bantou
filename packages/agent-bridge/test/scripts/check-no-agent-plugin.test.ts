import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

const SCRIPT = resolve(import.meta.dirname, "../../scripts/jai/check-no-agent-plugin.mjs");
const root = mkdtempSync(join(process.cwd(), ".t-agent-plugin-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = (): string => { const d = join(root, `c${n++}`); mkdirSync(d, { recursive: true }); return d; };
const put = (d: string, rel: string, body = "x") => { const p = join(d, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, body); };
const run = (args: string[], env: Record<string, string> = {}) => spawnSync("node", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, BANTOU_AGENT_PLUGIN_CHECK: "", ...env }, cwd: root });
const tgz = (dir: string, out: string) => execFileSync("tar", ["-czf", out, "-C", dir, "."]);

test("clean dir passes in both modes", () => {
  const d = fresh(); put(d, "bin/app.js", "console.log('hi')");
  assert.equal(run(["--strict", d]).status, 0);
  assert.equal(run([d]).status, 0);
});
test("path marker is found (strict fails)", () => {
  for (const rel of ["packages/agent-plugin/claude/index.js", "official-support-agent/x.js", "src/plugins/codex/run.js", "a/claude/plugin.mjs"]) {
    const d = fresh(); put(d, rel);
    const r = run(["--strict", d]);
    assert.equal(r.status, 1, rel); assert.match(r.stderr, /名前/);
  }
});
const MANIFEST = 'schemaVersion: 1,\n id: "codex",\n label: "Codex",\n transport: "cli",';
test("content markers are found", () => {
  for (const body of [MANIFEST, "x=createClaudePlugin({})", "createCodexPlugin()", "startCodexAppServer(o)"]) {
    const d = fresh(); put(d, "bin/x.js", body);
    const r = run(["--strict", d]);
    assert.equal(r.status, 1, body); assert.match(r.stderr, /中身/);
  }
});
test("Center's official declarations and the UI list are not false positives", () => {
  for (const body of [
    'export const D = [{ pluginId: "claude", distribution: "official-support-agent" }, { pluginId: "codex" }]; // packages/agent-plugin/',
    '[{ id: "claude", label: "Claude", available: true }, { id: "codex", label: "Codex", available: false }]',
    'schemaVersion: 1, id: "claude", label: "Claude"',
  ]) {
    const d = fresh(); put(d, "bin/x.js", body);
    assert.equal(run(["--strict", d]).status, 0, body);
  }
});
test("JAI markers are a separate class: warn-only in strict unless --strict-jai / env", () => {
  const d = fresh(); put(d, "bin/x.js", "createJaiPlugin(o)"); put(d, "src/plugins/jai/run.ts");
  const r = run(["--strict", d]); assert.equal(r.status, 0); assert.match(r.stderr, /警告/);
  assert.equal(run(["--strict", "--strict-jai", d]).status, 1);
  assert.equal(run(["--strict", d], { BANTOU_AGENT_PLUGIN_CHECK_JAI: "strict" }).status, 1);
  const e = fresh(); put(e, "bin/x.js", "x"); put(e, "b.js", "x = createCodexPlugin()");
  assert.equal(run(["--strict", e]).status, 1);
});
test("unreadable (too large) file is reported as unopened, not a crash", () => {
  const d = fresh(); const f = join(d, "big.bin");
  writeFileSync(f, ""); truncateSync(f, 600 * 1024 * 1024);
  const r = run(["--strict", d]); assert.equal(r.status, 1); assert.match(r.stderr, /開けない/);
  assert.equal(run([d]).status, 0);
});
test("tgz with marker inside is found; clean tgz passes", () => {
  const bad = fresh(); put(bad, "package/dist/a.js", 'createClaudePlugin()'); tgz(bad, join(root, "bad.tgz"));
  const ok = fresh(); put(ok, "package/dist/a.js", "ok"); tgz(ok, join(root, "ok.tgz"));
  const r = run(["--strict", join(root, "bad.tgz")]);
  assert.equal(r.status, 1); assert.match(r.stderr, /bad\.tgz!/);
  assert.equal(run(["--strict", join(root, "ok.tgz")]).status, 0);
});
test("binary-like executable is searched as a string", () => {
  const d = fresh();
  writeFileSync(join(d, "center-bin"), Buffer.concat([Buffer.from([0, 1, 2, 255, 254]), Buffer.from("/$bunfs/packages/agent-plugin/claude/x createCodexPlugin"), Buffer.from([0, 0])]));
  const ok = join(d, "ok-bin"); writeFileSync(ok, Buffer.from([0, 1, 2, 255]));
  assert.equal(run(["--strict", join(d, "center-bin")]).status, 1);
  assert.equal(run(["--strict", ok]).status, 0);
});
test("warn (default) prints and continues; strict by arg or env fails; arg beats env", () => {
  const d = fresh(); put(d, "plugins/claude/plugin.ts");
  const w = run([d]); assert.equal(w.status, 0); assert.match(w.stderr, /警告/);
  assert.equal(run(["--warn", d]).status, 0);
  assert.equal(run([d], { BANTOU_AGENT_PLUGIN_CHECK: "strict" }).status, 1);
  assert.equal(run(["--warn", d], { BANTOU_AGENT_PLUGIN_CHECK: "strict" }).status, 0);
  assert.equal(run(["--strict", d], { BANTOU_AGENT_PLUGIN_CHECK: "warn" }).status, 1);
});
test("usage errors", () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(["--bogus", "x"]).status, 2);
  assert.equal(run(["x"], { BANTOU_AGENT_PLUGIN_CHECK: "zzz" }).status, 2);
  assert.equal(run(["--strict", join(root, "nope")]).status, 1);
});
