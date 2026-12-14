/**
 * 名前つきの agent の起動の差分（codex）。会話の道の起動の組み立て（conversationLaunch。起こさない）で、command・引数・環境を比べる（実物の codex は起こさない）。
 * 既定（named 無し・空の named）は今と 1 byte も変わらず、名前つきは実行 file と CODEX_HOME だけが違う。
 * （claude の同じ確かめは agent-claude-golden.test.ts の「名前つきの agent」。）
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor, type NamedLaunch, type NamedResolve } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

interface L { cmd: string; args: string[]; env: Record<string, string> }

async function launchCodex(id: string, named?: NamedLaunch, namedResolve?: NamedResolve, out?: { error?: string; ok?: boolean }): Promise<L> {
  await mkdir(".test-tmp", { recursive: true });
  const dir = resolve(await mkdtemp(join(".test-tmp", "nal-")));
  const proj = join(dir, "proj");
  await mkdir(proj, { recursive: true });
  try {
    const cfg = parseConfig({ remoteControl: { restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
    const tokens = createSessionTokens();
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      adapters: { codex: createCodexAdapter({ log: () => {} }) },
      executables: { codex: { path: "/fake/default-codex", source: "test" } },
      wrapper: { core: createCore(), tokens, path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
    });
    sup.add({ name: "s1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent: "codex", ...(named ? { named } : {}), ...(namedResolve ? { namedResolve } : {}) });
    const r = await sup.conversationLaunch!("s1");
    await sup.shutdown();
    if (out) { out.ok = r.ok; if (!r.ok) out.error = r.error; }
    if (!r.ok) {
      if (out) return { cmd: "", args: [], env: {} };
      assert.fail(`${id}: 起動が組めない: ${r.error}`);
    }
    const l: L = { cmd: r.command, args: [...r.args], env: Object.fromEntries(Object.entries(r.env).map(([k, v]) => [k, String(v)])) };
    const tok = l.env.BANTOU_SESSION_TOKEN ?? "";
    const norm = (s: string) => (tok ? s.split(tok).join("<TOKEN>") : s).split(proj).join("<PROJECT>").split(dir).join("<DIR>");
    return { cmd: l.cmd, args: l.args.map(norm), env: Object.fromEntries(Object.entries(l.env).map(([k, v]) => [k, norm(v)])) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("codex: 既定（named 無し・空の named）は起動が 1 byte も変わらず、名前つきは実行 file と CODEX_HOME だけが違う", async () => {
  const base = await launchCodex("base");
  assert.deepEqual(await launchCodex("empty", {}), base);
  assert.deepEqual(await launchCodex("empty-env", { env: {} }), base);
  const named = await launchCodex("named", { executable: "/opt/named/codex", env: { CODEX_HOME: "/state/agent-homes/a-c1" } });
  // 会話の道では実行 file そのものが command になる（wrapper は無い）。実行 file 以外の引数は同じ
  assert.equal(base.cmd, "/fake/default-codex");
  assert.equal(named.cmd, "/opt/named/codex");
  assert.deepEqual(named.args, base.args);
  const { CODEX_HOME, ...rest } = named.env;
  const { CODEX_HOME: baseHome, ...baseRest } = base.env;
  assert.equal(CODEX_HOME, "/state/agent-homes/a-c1");
  assert.notEqual(baseHome, CODEX_HOME);
  assert.deepEqual(rest, baseRest);
  console.log(JSON.stringify({ default: { cmd: base.cmd, exe: base.cmd, CODEX_HOME_set: baseHome !== undefined }, named: { cmd: named.cmd, exe: named.cmd, CODEX_HOME } }));
});

test("namedResolve: 起動の直前に引き直す（add の後の path の変更が効く）。引けない時は組まず error と理由", async () => {
  let exe = "/opt/old/codex";
  const r1 = await launchCodex("resolve", undefined, () => ({ executable: exe, env: { CODEX_HOME: "/state/agent-homes/a-r1" } }));
  assert.equal(r1.cmd, "/opt/old/codex");
  exe = "/opt/new/codex";
  const r2 = await launchCodex("resolve2", { executable: "/opt/old/codex" }, () => ({ executable: exe, env: { CODEX_HOME: "/state/agent-homes/a-r1" } }));
  assert.equal(r2.cmd, "/opt/new/codex");
  const out: { status?: { state: string; lastError?: string | null }; count?: number } = {};
  await launchCodex("missing", undefined, () => ({ error: "agent「a-gone」が見つからない。session の設定で agent を選び直す" }), out);
  assert.equal(out.ok, false);
  assert.equal(out.error, "agent「a-gone」が見つからない。session の設定で agent を選び直す");
});
