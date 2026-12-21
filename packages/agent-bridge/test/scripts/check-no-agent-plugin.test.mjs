import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

const SCRIPT = resolve(import.meta.dirname, "../../scripts/jai/check-no-agent-plugin.mjs");
const root = mkdtempSync(join(process.cwd(), ".t-agent-plugin-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const d = join(root, `c${n++}`); mkdirSync(d, { recursive: true }); return d; };
const put = (d, rel, body = "x") => { const p = join(d, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, body); };
const run = (args, env = {}) => spawnSync("node", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, BANTOU_AGENT_PLUGIN_CHECK: "", ...env }, cwd: root });
const tgz = (dir, out) => execFileSync("tar", ["-czf", out, "-C", dir, "."]);

test("clean dir passes in both modes", () => {
  const d = fresh(); put(d, "bin/app.js", "console.log('hi')");
  assert.equal(run(["--strict", d]).status, 0);
  assert.equal(run([d]).status, 0);
});
test("path marker is found (strict fails)", () => {
  for (const rel of ["packages/agent-plugin/claude/index.js", "official-support-agent/x.js", "src/plugins/codex/run.js", "a/jai/plugin.mjs"]) {
    const d = fresh(); put(d, rel);
    const r = run(["--strict", d]);
    assert.equal(r.status, 1, rel); assert.match(r.stderr, /名前/);
  }
});
test("content markers are found", () => {
  for (const body of ['x = {pluginId: "claude"}', 'schemaVersion: 1, id: "codex",\n label: "Codex"', "{id:JAI_AGENT_ID,label:1}", "see packages/agent-plugin/codex", "import 'official-support-agent'", "require('./plugins/claude/plugin')"]) {
    const d = fresh(); put(d, "bin/x.js", body);
    const r = run(["--strict", d]);
    assert.equal(r.status, 1, body); assert.match(r.stderr, /中身/);
  }
});
test("tgz with marker inside is found; clean tgz passes", () => {
  const bad = fresh(); put(bad, "package/dist/a.js", 'pluginId: "claude"'); tgz(bad, join(root, "bad.tgz"));
  const ok = fresh(); put(ok, "package/dist/a.js", "ok"); tgz(ok, join(root, "ok.tgz"));
  const r = run(["--strict", join(root, "bad.tgz")]);
  assert.equal(r.status, 1); assert.match(r.stderr, /bad\.tgz!/);
  assert.equal(run(["--strict", join(root, "ok.tgz")]).status, 0);
});
test("binary-like executable is searched as a string", () => {
  const d = fresh();
  writeFileSync(join(d, "center-bin"), Buffer.concat([Buffer.from([0, 1, 2, 255, 254]), Buffer.from("/$bunfs/packages/agent-plugin/claude/x"), Buffer.from([0, 0])]));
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
