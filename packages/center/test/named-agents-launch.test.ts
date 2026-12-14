/**
 * 名前つきの agent の起動の差分（codex）。偽の spawn で、wrapper に渡る command・引数・環境を比べる（実物の codex は起こさない）。
 * 既定（named 無し・空の named）は今と 1 byte も変わらず、名前つきは実行 file と CODEX_HOME だけが違う。
 * （claude の同じ確かめは agent-claude-golden.test.ts の「名前つきの agent」。）
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor, type ChildLike, type NamedLaunch, type NamedResolve, type SpawnImpl } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

class Fake extends EventEmitter implements ChildLike {
  pid = 5000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable = new Writable({
    write: (chunk, _e, cb) => {
      for (const l of String(chunk).split("\n")) if (l && (JSON.parse(l) as { t?: string }).t === "stop") setImmediate(() => this.finish(143));
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  finish(code: number): void {
    this.stdout.write(`${JSON.stringify({ t: "exit", code, signal: null })}\n`);
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
}

interface L { cmd: string; args: string[]; env: Record<string, string> }

async function launchCodex(id: string, named?: NamedLaunch, namedResolve?: NamedResolve, out?: { status?: { state: string; lastError?: string | null }; count?: number }): Promise<L> {
  await mkdir(".test-tmp", { recursive: true });
  const dir = resolve(await mkdtemp(join(".test-tmp", "nal-")));
  const proj = join(dir, "proj");
  await mkdir(proj, { recursive: true });
  try {
    const cfg = parseConfig({ remoteControl: { restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
    const ls: L[] = [];
    const spawnImpl: SpawnImpl = (cmd, args, o) => {
      ls.push({ cmd, args: [...args], env: Object.fromEntries(Object.entries(o.env ?? {}).map(([k, v]) => [k, String(v)])) });
      return new Fake();
    };
    const tokens = createSessionTokens();
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      spawnImpl,
      adapters: { codex: createCodexAdapter({ log: () => {} }) },
      executables: { codex: { path: "/fake/default-codex", source: "test" } },
      wrapper: { core: createCore(), tokens, path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
    });
    sup.add({ name: "s1", path: proj, spawn: "same-dir", permissionMode: "default", autostart: false }, { wrapper: true, agent: "codex", ...(named ? { named } : {}), ...(namedResolve ? { namedResolve } : {}) });
    const st = await sup.start("s1").catch(() => undefined);
    if (out) { out.status = st as never; out.count = ls.length; }
    await sup.shutdown();
    if (out && ls.length === 0) return { cmd: "", args: [], env: {} };
    assert.ok(ls.length >= 1, `${id}: 起動が無い`);
    const l = ls[0]!;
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
  assert.equal(named.cmd, base.cmd);
  assert.equal(named.args.length, base.args.length);
  const diffs = named.args.map((a, i) => [i, base.args[i], a] as const).filter(([, b, a]) => b !== a);
  assert.deepEqual(diffs.map(([, b, a]) => [b, a]), [["/fake/default-codex", "/opt/named/codex"]]);
  const { CODEX_HOME, ...rest } = named.env;
  const { CODEX_HOME: baseHome, ...baseRest } = base.env;
  assert.equal(CODEX_HOME, "/state/agent-homes/a-c1");
  assert.notEqual(baseHome, CODEX_HOME);
  assert.deepEqual(rest, baseRest);
  console.log(JSON.stringify({ default: { cmd: base.cmd, exe: "/fake/default-codex", CODEX_HOME_set: baseHome !== undefined }, named: { cmd: named.cmd, exe: "/opt/named/codex", CODEX_HOME } }));
});

test("namedResolve: 起動の直前に引き直す（add の後の path の変更が効く）。引けない時は起こさず error と理由", async () => {
  let exe = "/opt/old/codex";
  const r1 = await launchCodex("resolve", undefined, () => ({ executable: exe, env: { CODEX_HOME: "/state/agent-homes/a-r1" } }));
  assert.ok(r1.args.includes("/opt/old/codex"));
  exe = "/opt/new/codex";
  const r2 = await launchCodex("resolve2", { executable: "/opt/old/codex" }, () => ({ executable: exe, env: { CODEX_HOME: "/state/agent-homes/a-r1" } }));
  assert.ok(r2.args.includes("/opt/new/codex") && !r2.args.includes("/opt/old/codex"));
  const out: { status?: { state: string; lastError?: string | null }; count?: number } = {};
  await launchCodex("missing", undefined, () => ({ error: "agent「a-gone」が見つからない。session の設定で agent を選び直す" }), out);
  assert.equal(out.count, 0);
  assert.equal(out.status?.state, "error");
  assert.equal(out.status?.lastError, "起動失敗: agent「a-gone」が見つからない。session の設定で agent を選び直す");
});
