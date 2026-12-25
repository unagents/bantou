/**
 * Issue #126: 起動の option を解く入口は conversationLaunch → adapter.buildLaunch の 1 か所。
 * ここでは入口へ渡る入力（LaunchInput）を偽の部品で控え、1 起動 1 回の解決・env の優先順位・home・option の無い plan を断る事を確かめる。
 * 実 CLI は起こさない（組み立てだけ）。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import type { InteractiveAgentAdapter, LaunchInput } from "../src/agents/types.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor, type NamedLaunch } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

const ROOT = mkdtempSync(join(tmpdir(), "bantou-126-entry-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

function rig(o: { stripOptions?: boolean; wrongKind?: boolean; named?: NamedLaunch; rcEnv?: Record<string, string>; projectEnv?: Record<string, string> } = {}) {
  const seen: LaunchInput[] = [];
  const real = createCodexAdapter({ log: () => {} });
  const fake = Object.assign(Object.create(real) as InteractiveAgentAdapter, {
    buildLaunch: async (input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv) => {
      seen.push(input);
      const plan = { ...(await real.buildLaunch(input, exe, baseEnv)) };
      if (o.stripOptions) delete plan.options;
      if (o.wrongKind) plan.options = { kind: "jai", start: {} } as never;
      return plan;
    },
  }) as InteractiveAgentAdapter;
  const tokens = createSessionTokens();
  const cfg = parseConfig({ remoteControl: { restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200, ...(o.rcEnv ? { env: o.rcEnv } : {}) }, logDir: join(ROOT, "logs") }, join(ROOT, "c.json"));
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    adapters: { codex: fake } as never,
    executables: { claude: { path: "/fake/default-claude", source: "test" }, codex: { path: "/fake/default-codex", source: "test" } },
    wrapper: { core: createCore(), tokens, path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
  });
  sup.add({ name: "s1", path: ROOT, spawn: "same-dir", permissionMode: "default", autostart: false, ...(o.projectEnv ? { env: o.projectEnv } : {}) }, { wrapper: true, agent: "codex", ...(o.named ? { named: o.named } : {}) });
  return { sup, seen, tokens };
}

test("#126 単一入口: 1 回の conversationLaunch で buildLaunch は 1 回だけ呼ばれ、型付きの option と発行した token が結果に載る", async () => {
  const r = rig();
  const out = await r.sup.conversationLaunch!("s1");
  await r.sup.shutdown();
  assert.ok(out.ok, out.ok ? "" : out.error);
  assert.equal(r.seen.length, 1);
  assert.equal(out.options?.kind, "codex");
  assert.equal(r.seen[0]!.cwd, ROOT);
  assert.equal(out.cwd, ROOT);
  const tok = String(out.env.BANTOU_SESSION_TOKEN ?? "");
  assert.ok(tok.length > 0);
  assert.equal(r.seen[0]!.secretEnv?.BANTOU_SESSION_TOKEN, tok);
  assert.equal(r.tokens.verify("s1", tok), true);
});

test("#126 単一入口: env は remoteControl.env < project.env < 名前つき agent の env の順で入口に渡り、home は名前つき agent の env から決まる", async () => {
  const r = rig({
    rcEnv: { P126_A: "rc", P126_B: "rc", P126_C: "rc" },
    projectEnv: { P126_B: "project", P126_C: "project" },
    named: { env: { P126_C: "named", CODEX_HOME: "/state/agent-homes/p126" } },
  });
  const out = await r.sup.conversationLaunch!("s1");
  await r.sup.shutdown();
  assert.ok(out.ok, out.ok ? "" : out.error);
  assert.equal(r.seen.length, 1);
  assert.deepEqual(r.seen[0]!.configEnv, { P126_A: "rc", P126_B: "project", P126_C: "named", CODEX_HOME: "/state/agent-homes/p126" });
  assert.equal(r.seen[0]!.home?.dir, "/state/agent-homes/p126");
  assert.equal(out.env.P126_A, "rc");
  assert.equal(out.env.P126_B, "project");
  assert.equal(out.env.P126_C, "named");
  assert.equal(out.env.CODEX_HOME, "/state/agent-homes/p126");
});

test("#126 単一入口: 型付きの option を載せない plan は断り、発行した token を破棄する（既定値で黙って起こさない）", async () => {
  const r = rig({ stripOptions: true });
  const out = await r.sup.conversationLaunch!("s1");
  await r.sup.shutdown();
  assert.deepEqual(out, { ok: false, error: "組み立てに失敗: 起動の option が無い" });
  assert.equal(r.seen.length, 1);
  assert.equal(r.tokens.has("s1"), false);
});

test("#126 単一入口: 参照フォルダは setAddDirs で写した今の値が、許可の方式は project の値が、型付きの option に載る", async () => {
  const r = rig();
  const a = await r.sup.conversationLaunch!("s1");
  r.sup.setAddDirs("s1", ["/p126/ref-b"]);
  const b = await r.sup.conversationLaunch!("s1");
  await r.sup.shutdown();
  if (!a.ok) throw new Error(a.error);
  if (!b.ok) throw new Error(b.error);
  const oa = a.options as { kind: string; addDirs?: string[]; permissionMode?: string };
  const ob = b.options as { kind: string; addDirs?: string[]; permissionMode?: string };
  assert.equal(oa.kind, "codex");
  assert.deepEqual(oa.addDirs, []);
  assert.equal(oa.permissionMode, "default");
  assert.deepEqual(ob.addDirs, ["/p126/ref-b"]);
  assert.equal(ob.permissionMode, "default");
  assert.equal(r.seen.length, 2);
  assert.deepEqual(r.seen[1]!.addDirs, ["/p126/ref-b"]);
});

test("#126 単一入口: 部品の種類と違う kind の option を載せた plan は断り、発行した token を破棄する（option を捨てて既定値で黙って起こさない）", async () => {
  const r = rig({ wrongKind: true });
  const out = await r.sup.conversationLaunch!("s1");
  await r.sup.shutdown();
  assert.deepEqual(out, { ok: false, error: "組み立てに失敗: 起動の option の種類が違う（codex の起動に jai）" });
  assert.equal(r.seen.length, 1);
  assert.equal(r.tokens.has("s1"), false);
});
