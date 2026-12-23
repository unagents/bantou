/**
 * Issue #126: 起動の env の採用順を、部品（claude・codex・jai）ごとに現状のまま固定する特性試験。
 * 入口は adapter.buildLaunch。ここでは LaunchInput の configEnv・home.env・secretEnv と center の env（baseEnv）に同じ名前を置き、
 * 最終の plan.env にどれが残るかを比べる。実 CLI は起こさない（組み立てだけ）。
 * remoteControl.env < project.env < 名前つき agent の env（configEnv の中の順）は launch-options-single-entry.test.ts が見る。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createClaudeAdapter } from "../src/agents/claude/adapter.js";
import { createCodexAdapter } from "../src/agents/codex/adapter.js";
import { buildCodexLaunch } from "../src/agents/codex/launch.js";
import { createJaiAdapter } from "../src/agents/jai/adapter.js";
import type { LaunchInput } from "../src/agents/types.js";

const ROOT = mkdtempSync(join(tmpdir(), "bantou-126-env-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({ session: "env-126", cwd: ROOT, mode: { kind: "new" }, mcp: {}, secretEnv: {}, home: { id: "default", env: {}, dir: ROOT }, cols: 80, rows: 24, host: { hookUrl: () => null, log: () => {} }, ...over });
const exe = { path: "not-executed-agent-126" };

test("#126 env の順（codex）: center の env < configEnv < home.env < secretEnv", async () => {
  const plan = await createCodexAdapter({ log: () => {} }).buildLaunch(
    input({
      configEnv: { P126_B: "config", P126_C: "config", BANTOU_P126: "config" },
      home: { id: "default", env: { P126_C: "home", BANTOU_P126: "home" }, dir: ROOT },
      secretEnv: { BANTOU_P126: "secret" },
    }),
    exe,
    { P126_A: "base", P126_B: "base", P126_C: "base", BANTOU_P126: "base" },
  );
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.env.P126_A, "base");
  assert.equal(plan.env.P126_B, "config");
  assert.equal(plan.env.P126_C, "home");
  assert.equal(plan.env.BANTOU_P126, "secret");
});

test("#126 env の順（jai）: center の env < configEnv < secretEnv。home.env は載せない（現状）", async () => {
  const plan = await createJaiAdapter({ log: () => {} }).buildLaunch(
    input({
      configEnv: { P126_B: "config", BANTOU_P126: "config" },
      home: { id: "default", env: { P126_H: "home" }, dir: ROOT },
      secretEnv: { BANTOU_P126: "secret" },
    }),
    exe,
    { P126_A: "base", P126_B: "base", BANTOU_P126: "base" },
  );
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.env.P126_A, "base");
  assert.equal(plan.env.P126_B, "config");
  assert.equal(plan.env.BANTOU_P126, "secret");
  assert.equal(plan.env.P126_H, undefined);
});

test("#126 env の順（claude）: center の env < configEnv < secretEnv", async () => {
  const plan = await createClaudeAdapter({ log: () => {}, mcpUrl: () => null }).buildLaunch(
    input({
      configEnv: { P126_B: "config", BANTOU_SESSION_TOKEN: "config" },
      secretEnv: { BANTOU_SESSION_TOKEN: "secret" },
    }),
    exe,
    { P126_A: "base", P126_B: "base", BANTOU_SESSION_TOKEN: "base" },
  );
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.env.P126_A, "base");
  assert.equal(plan.env.P126_B, "config");
  assert.equal(plan.env.BANTOU_SESSION_TOKEN, "secret");
});

test("#126 env の順（codex）: MCP の定義から center が起こした変数（BANTOU_CODEX_SECRET_<n>）は、同じ名前の secretEnv より後に載る（現状）", async () => {
  const plan = await buildCodexLaunch(
    input({
      secretEnv: { BANTOU_CODEX_SECRET_0: "secret", BANTOU_P126_REF: "x" },
      mcp: { remote: { type: "http", url: "https://fixture.invalid/mcp", headers: { "X-Mixed": "k-${BANTOU_P126_REF}-v" } } } as unknown as LaunchInput["mcp"],
    }),
    exe,
    {},
  );
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.env.BANTOU_P126_REF, "x");
  assert.equal(plan.env.BANTOU_CODEX_SECRET_0, "k-x-v");
});

test("#126 codex の許可と参照フォルダ（現状）: TUI の argv は --add-dir と固定の -s workspace-write -a on-request。型付きの option にも参照フォルダと許可の方式が載る（会話の道はそれを使う）", async () => {
  const plan = await buildCodexLaunch(input({ addDirs: ["/p126/ref"], permissionMode: "plan" } as unknown as Partial<LaunchInput>), exe, {});
  assert.equal(plan.refuse, undefined);
  const a = plan.args;
  const d = a.indexOf("--add-dir");
  assert.deepEqual(a.slice(d, d + 2), ["--add-dir", "/p126/ref"]);
  const s = a.indexOf("-s");
  assert.deepEqual(a.slice(s, s + 4), ["-s", "workspace-write", "-a", "on-request"]);
  assert.equal(plan.options?.kind, "codex");
  const o = plan.options as { addDirs?: string[]; permissionMode?: string };
  assert.deepEqual(o.addDirs, ["/p126/ref"]);
  assert.equal(o.permissionMode, "plan");
  assert.deepEqual(Object.keys(plan.options ?? {}).sort(), ["addDirs", "config", "kind", "permissionMode"]);
});
