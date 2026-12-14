/**
 * claude の起動の出力の固定（golden test）。openspec change add-agent-adapters の task 2.1。
 *
 * 目的: claude の知識（引数・環境変数・--mcp-config・--settings・system 指示・画面の読み取り・引数の伏せ方）を差し替えの部品へ移す時に、
 * 出力が 1 文字でも変われば落ちるようにする。期待の値は test/golden/claude/ の読める形の file。
 * 普通に流すと比べるだけ。作り直しは env BANTOU_UPDATE_GOLDEN=1 を渡した時だけ（差分を git diff で確かめる）。
 *
 * golden に入れる前に置き換える物（これだけ。入力を固定できる物は置き換えず、入力の側を固定している）:
 *   - <PROJECT>            session の作業 dir（test ごとの一時 dir。出力 style の file を実際に書くため実在の path が要る）
 *   - <TOKEN>              BANTOU_SESSION_TOKEN の値（起動ごとの乱数）
 *   - <MESSENGER_VERSION>  wrapper.ts の MESSENGER_VERSION（messenger の版。版を上げただけでは落とさない）
 *   - <SYSTEM-INSTRUCTIONS ...>  実の system 指示を使う scenario で、--append-system-prompt の先頭の system 指示の全文（全文は system-instructions.md で固定）
 * 固定した入力: claude の path = fake-claude、wrapper の path = /fake/bantou-pty-wrapper、center の自己再実行 = /fake/bantou-center、
 *   窓口の URL = http://127.0.0.1:4567/mcp/session、統括の port = 7911、cols / rows は既定、鍵・token・URL はすべて作り物の値。
 * 部品の id・version（base-spec@1 など）と hook の event の一覧は置き換えず、そのまま golden に入る（変えたら落ちるのが狙い）。
 *
 * 今の test（remote-control-wrapper.test.ts など）と重なる確認は、そちらに任せ、ここは「全体の出力の固定」だけを足す。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { transcriptDir } from "../src/agents/claude/transcript.js";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import { parseConfig, PERMISSION_MODES, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createSessionTokens } from "../src/session-auth.js";
import { AUTH_TAIL, CONSENT_PROMPT, detectAuthEvent, detectConnected, extractUrls, findLoginUrl, findSessionUrl, fuzzyIndexOf, windowConnected } from "../src/agents/claude/screen.js";
import { redactSessionArgs } from "../src/agents/claude/launch.js";
import {
  createRemoteControlSupervisor,
  type AuthState,
  type ChildLike,
  type RcStatus,
  type SpawnImpl,
} from "../src/remote-control.js";
import { CLAUDE_PARENT_SESSION_ENV_NAMES } from "../src/agents/claude/parent-env.js";
import { buildSessionMcp } from "../src/mcp-session.js";
import type { ConnectionsData } from "../src/mcp-connections.js";
import { composeAddDirs, composeInstructions, composeOutputStyle, type ProjectSettings } from "../src/project-settings.js";
import { applyOpenspec } from "../src/schema-server.js";
import { applicableParts, buildSystemInstructions, partLabel, SYSTEM_INSTRUCTION_PARTS } from "../src/system-instructions.js";
import { TRUST_PROMPT_DROPS, TRUST_PROMPT_TEXT } from "../src/agents/claude/setup-screens.js";
import { LAUNCHER_KEY_ENV } from "../src/launcher.js";
import { MESSENGER_VERSION } from "../src/wrapper.js";
import { expectGolden } from "./helpers/golden.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

// ---- 偽の wrapper（spawn の結果） ----

class Fake extends EventEmitter implements ChildLike {
  pid = 4000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  lines: Record<string, unknown>[] = [];
  stdin: Writable = new Writable({
    write: (chunk, _e, cb) => {
      for (const l of String(chunk).split("\n")) {
        if (!l) continue;
        const m = JSON.parse(l) as Record<string, unknown>;
        this.lines.push(m);
        if (m.t === "stop") setImmediate(() => this.finish(143));
      }
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  text(data: string): void {
    this.stdout.write(`${JSON.stringify({ t: "text", data })}\n`);
  }
  finish(code: number): void {
    this.stdout.write(`${JSON.stringify({ t: "exit", code, signal: null })}\n`);
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
  inputs(): string[] {
    return this.lines.filter((l) => l.t === "input").map((l) => Buffer.from(l.data as string, "base64").toString());
  }
}

interface Launch {
  cmd: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  child: Fake;
}

const MCP_URL = "http://127.0.0.1:4567/mcp/session";
const SCHEMA_URL = "http://127.0.0.1:7000/mcp/schemas";
const COORD = { type: "http", url: "http://127.0.0.1:7911/mcp", headers: { Authorization: "Bearer FAKE-COORD-KEY" } };
const secretsOf = (m: Record<string, string>) => ({ get: (n: string) => (m[n] !== undefined ? { value: m[n], rev: 1, updatedAt: "" } : undefined) });

/** scenario の入力。 */
interface Scn {
  id: string;
  mode?: string;
  model?: string;
  resume?: boolean;
  prompt?: string;
  common?: ProjectSettings;
  own?: ProjectSettings;
  /** 窓口の URL。null = http で待ち受けていない。 */
  mcpUrl?: string | null;
  /** system 指示: "fake" = 短い作り物（組み立ての順だけ見る）、"real" = 実の buildSystemInstructions。 */
  system?: "fake" | "real";
  memory?: Record<string, unknown>;
  conns?: ConnectionsData;
  openspec?: "schema" | "noschema";
  servers?: string[];
  /** 1 回目の起動の後の動き。restart = 異常終了 → 自動の再起動、fallback = --continue が早期終了 → 素の起動。 */
  after?: "restart" | "fallback" | "restart-after-written";
  /** 名前つきの agent の起動の差分（supervisor.add の named）。 */
  named?: { executable?: string; env?: Record<string, string> };
}

const OUT = "<json>";
interface Result {
  scn: Scn;
  launches: Launch[];
  token: string;
  projectPath: string;
  status: RcStatus;
  /** 実 system 指示の文脈（real の時）。 */
  sysCtx?: { session: string; memory: boolean; coordinator: boolean; resession: boolean; servers?: string[] };
}

async function run(scn: Scn): Promise<Result> {
  await mkdir(".test-tmp", { recursive: true });
  const dir = resolve(await mkdtemp(join(".test-tmp", "acg-")));
  const projectPath = join(dir, "proj");
  await mkdir(projectPath, { recursive: true });
  try {
    const cfg = parseConfig({ remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
    const ls: Launch[] = [];
    const spawnImpl: SpawnImpl = (cmd, args, o) => {
      const child = new Fake();
      ls.push({ cmd, args, cwd: o.cwd, env: o.env, child });
      return child;
    };
    const url = scn.mcpUrl === undefined ? MCP_URL : scn.mcpUrl;
    let sysCtx: Result["sysCtx"];
    const supervisor = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      spawnImpl,
      ...(scn.memory ? { memoryOf: () => scn.memory! } : {}),
      ...(scn.conns || scn.openspec
        ? {
            mcpOf: (name: string) => {
              const mcp = buildSessionMcp(scn.conns ?? { version: 1, common: {}, sessions: {} }, secretsOf({ tool1key: "FAKE-LEGACY-SECRET" }), name, { port: 7911 });
              if (scn.openspec) applyOpenspec(mcp, { openspecUrl: "http://127.0.0.1:7800/mcp?x=1", schema: scn.openspec === "schema" ? { type: "http", url: SCHEMA_URL } : undefined });
              return mcp;
            },
          }
        : {}),
      ...(scn.servers ? { serversOf: () => scn.servers } : {}),
      ...(scn.system === "fake"
        ? { systemInstructions: { build: ({ session }: { session: string }) => `SYS[${session}]`, labels: ["fake@1"] } }
        : scn.system === "real"
          ? {
              systemInstructions: {
                build: (ctx: Parameters<typeof buildSystemInstructions>[0]) => {
                  sysCtx = { session: ctx.session, memory: !!ctx.memory, coordinator: !!ctx.coordinator, resession: !!ctx.resession, ...(ctx.servers ? { servers: ctx.servers } : {}) };
                  return buildSystemInstructions(ctx);
                },
                labels: (ctx: Parameters<typeof buildSystemInstructions>[0]) => applicableParts(ctx).map(partLabel),
              },
            }
          : {}),
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => url, statusLineSelf: ["/fake/bantou-center"] },
    });
    const project: ProjectConfig = { name: "pm1", path: projectPath, spawn: "same-dir", permissionMode: (scn.mode ?? "plan") as ProjectConfig["permissionMode"], autostart: false };
    const instr = composeInstructions(scn.common, scn.own);
    const dirs = composeAddDirs(scn.common, scn.own);
    const style = composeOutputStyle(scn.common, scn.own);
    // model は config の remoteControl.model（session 起動のたびに読み直す値）
    if (scn.model) cfg.remoteControl.model = scn.model;
    supervisor.add(project, { wrapper: true, ...(instr ? { instructions: instr } : {}), ...(dirs.length ? { addDirs: dirs } : {}), ...(style ? { outputStyle: style } : {}), ...(scn.named ? { named: scn.named } : {}) });
    await supervisor.start("pm1", { ...(scn.resume ? { resume: true } : {}), ...(scn.prompt ? { prompt: scn.prompt } : {}) });
    if (scn.after === "restart-after-written") {
      // 指示が記録に書かれた後に終わった: 起こし直しに指示は付かない
      const tdir = transcriptDir(projectPath, ls[0]!.env);
      await mkdir(tdir, { recursive: true });
      await writeFile(join(tdir, "t.jsonl"), `${JSON.stringify({ type: "user", message: { content: scn.prompt } })}\n`);
      ls[0]!.child.finish(1);
      await until(() => ls.length >= 2);
    } else if (scn.after === "restart") {
      ls[0]!.child.finish(1);
      await until(() => ls.length >= 2);
    } else if (scn.after === "fallback") {
      ls[0]!.child.finish(1);
      await until(() => ls.length >= 2);
    }
    const status = supervisor.status("pm1");
    const token = String(ls[0]!.env.BANTOU_SESSION_TOKEN);
    await supervisor.shutdown();
    return { scn, launches: ls, token, projectPath, status, ...(sysCtx ? { sysCtx } : {}) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- 置き換え ----

const norm = (s: string, r: Pick<Result, "token" | "projectPath">): string => s.split(r.projectPath).join("<PROJECT>").split(r.token).join("<TOKEN>").split(MESSENGER_VERSION).join("<MESSENGER_VERSION>");
const jsonArg = (args: string[], flag: string): unknown => {
  const i = args.indexOf(flag);
  return i < 0 ? undefined : JSON.parse(args[i + 1]!);
};
const pretty = (v: unknown, r: Pick<Result, "token" | "projectPath">): string => norm(JSON.stringify(v, null, 2), r);

/** 引数の列を 1 行 1 引数の読める形にする。JSON の 2 引数は別の golden で固定するので <json> と書く。実 system 指示の全文は system-instructions.md で固定。 */
function renderArgs(l: Launch, r: Result): string {
  const sys = r.scn.system === "real" && r.sysCtx ? buildSystemInstructions(r.sysCtx) : null;
  return l.args
    .map((a, i) => {
      const prev = l.args[i - 1];
      if (prev === "--mcp-config" || prev === "--settings") return `  ${OUT}`;
      if (prev === "--append-system-prompt" && sys !== null && a.startsWith(sys)) return `  ${JSON.stringify(`<SYSTEM-INSTRUCTIONS ${JSON.stringify(r.sysCtx)}>${norm(a.slice(sys.length), r)}`)}`;
      return `  ${JSON.stringify(norm(a, r))}`;
    })
    .join("\n");
}

// ---- 1. 引数 ----

const RC_BASE: Scn = { id: "base", system: "fake" };
const matrix: Scn[] = [];
// permission mode の各段 × 新しい会話 / --continue × 起動の指示 あり / なし
for (const mode of PERMISSION_MODES)
  for (const resume of [false, true])
    for (const prompt of [undefined, "最初の指示\n二行目 -- --flag"])
      matrix.push({ ...RC_BASE, id: `mode=${mode} resume=${resume} prompt=${prompt ? "yes" : "none"}`, mode, resume, ...(prompt ? { prompt } : {}) });
// model あり / なし（resume との組み）
for (const resume of [false, true]) matrix.push({ ...RC_BASE, id: `model=opus resume=${resume}`, model: "opus", resume });
// add-dir 0 / 1 / 複数（共通と session の重なり。共通が先・重複は除く）
matrix.push({ ...RC_BASE, id: "add-dir none" });
matrix.push({ ...RC_BASE, id: "add-dir 1 (common only)", common: { addDirs: ["/ref/a"] } });
matrix.push({ ...RC_BASE, id: "add-dir 1 (own only)", own: { addDirs: ["/ref/b"] } });
matrix.push({ ...RC_BASE, id: "add-dir many (common + own, overlap /ref/a)", common: { addDirs: ["/ref/a", "/ref/c"] }, own: { addDirs: ["/ref/a", "/ref/b"] } });
// 出力 style あり / なし（own が共通に勝つ）
matrix.push({ ...RC_BASE, id: "output-style own", own: { outputStyle: "own style" } });
matrix.push({ ...RC_BASE, id: "output-style common only", common: { outputStyle: "common style" } });
matrix.push({ ...RC_BASE, id: "output-style own wins over common", common: { outputStyle: "common style" }, own: { outputStyle: "own style" } });
// 利用者の追加指示（共通だけ / session だけ / 両方 / なし）× system 指示 あり / なし
for (const system of ["fake", undefined] as const) {
  const s = system ? { system } : {};
  matrix.push({ id: `instructions none system=${system ?? "none"}`, ...s });
  matrix.push({ id: `instructions common-only system=${system ?? "none"}`, ...s, common: { instructions: "common rule" } });
  matrix.push({ id: `instructions own-only system=${system ?? "none"}`, ...s, own: { instructions: "own rule" } });
  matrix.push({ id: `instructions both system=${system ?? "none"}`, ...s, common: { instructions: "common rule" }, own: { instructions: "own rule\n二行目" } });
}
// 窓口が無い（stdio）
matrix.push({ ...RC_BASE, id: "no mcp url (stdio)", mcpUrl: null });
matrix.push({ ...RC_BASE, id: "no mcp url + output-style", mcpUrl: null, own: { outputStyle: "s" } });
// 実の system 指示が先頭に付く + 利用者の指示は空行を挟んで後ろ
matrix.push({ id: "real system + instructions both", system: "real", common: { instructions: "common rule" }, own: { instructions: "own rule" }, memory: { type: "http", url: "https://memory.example/mcp" }, servers: ["srv-a"] });
// 素の起動への切り替え、自動の再起動
matrix.push({ ...RC_BASE, id: "fallback: --continue early exit -> plain start", resume: true, after: "fallback" });
matrix.push({ ...RC_BASE, id: "fallback with prompt (prompt carried over)", resume: true, prompt: "引き継ぐ指示", after: "fallback" });
matrix.push({ ...RC_BASE, id: "auto restart (new conversation, continueOnRestart default)", after: "restart" });
matrix.push({ ...RC_BASE, id: "auto restart: unwritten prompt is carried over", prompt: "一回だけの指示", after: "restart" });
matrix.push({ ...RC_BASE, id: "auto restart after the prompt was written: prompt not carried", prompt: "一回だけの指示", after: "restart-after-written" });
// 全部入り
matrix.push({
  id: "everything",
  system: "fake",
  mode: "bypassPermissions",
  model: "sonnet",
  resume: true,
  prompt: "go",
  common: { instructions: "C", addDirs: ["/ref/a"], outputStyle: "cs" },
  own: { instructions: "O", addDirs: ["/ref/a", "/ref/b"] },
  memory: { type: "http", url: "https://memory.example/mcp" },
});

test("golden 1: claude の起動の command と引数の全部（組み合わせごと）", async () => {
  const out: string[] = [];
  for (const scn of matrix) {
    const r = await run(scn);
    out.push(`## ${scn.id}`);
    r.launches.forEach((l, i) => {
      out.push(`launch ${i + 1}: command=${l.cmd} cwd=${norm(l.cwd, r)}`);
      out.push("args:");
      out.push(renderArgs(l, r));
    });
    out.push(`status.args: ${JSON.stringify(r.status.args!.map((a) => norm(a, r)))}`);
    out.push(`status.instructions: ${r.status.instructions}  systemInstructions: ${JSON.stringify(r.status.systemInstructions ?? null)}`);
    out.push("");
  }
  expectGolden("claude/args.md", out.join("\n"));
  // 組み合わせの数を固定する（matrix の増減に気づく）
  assert.equal(matrix.length, 24 + 2 + 4 + 3 + 8 + 2 + 1 + 4 + 2);
});

// ---- 2. 子の環境変数 ----

async function withEnv<T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test("golden 2: 子の環境変数（消す物・足す物・そのまま渡す物）と、値が引数に出ない事", async () => {
  const SECRETS = ["FAKE-MEM-BEARER", "FAKE-HEADER-SECRET", "FAKE-ENV-SECRET", "FAKE-LEGACY-SECRET", "FAKE-OLD-KEY", "FAKE-LAUNCHER-KEY", "FAKE-API-KEY", "FAKE-INHERITED-MEM", "FAKE-INHERITED-MCP"];
  const base: Record<string, string> = {
    PATH: "/usr/bin",
    HOME: "/home/example",
    PASSTHRU_PLAIN: "plain",
    CLAUDE_CONFIG_DIR: "/cfg/claude",
    CLAUDE_CODE_USE_BEDROCK: "1",
    ANTHROPIC_BASE_URL: "https://api.example",
    ANTHROPIC_API_KEY: "FAKE-API-KEY",
    TMUX: "/tmp/tmux-0/default,1,0",
    AGENT_MESSENGER_NAME: "inherited-name",
    BANTOU_SESSION_TOKEN: "stale-inherited-token",
    BANTOU_MEMORY_TOKEN: "FAKE-INHERITED-MEM",
    BANTOU_MEMORY_SECRET_9: "FAKE-INHERITED-MEM",
    BANTOU_MCP_SECRET_9: "FAKE-INHERITED-MCP",
    BANTOU_MCP_KEY_OLD: "FAKE-OLD-KEY",
    [LAUNCHER_KEY_ENV]: "FAKE-LAUNCHER-KEY",
  };
  for (const n of CLAUDE_PARENT_SESSION_ENV_NAMES) base[n] = "parent";
  const conns: ConnectionsData = {
    version: 1,
    common: {
      hdr: { type: "http", url: "https://hdr.example/mcp", headers: { "X-Key": "FAKE-HEADER-SECRET", "X-Ref": "${USER_VAR}" } },
      std: { type: "stdio", command: "echo", args: ["x"], env: { SECRET_ENV: "FAKE-ENV-SECRET" } },
      tool1: { transport: "http", url: "https://tools.example/mcp", auth: { header: "X-Api", format: "Key {secret}", secret: "tool1key" } },
    },
    sessions: {},
  };
  const memory = { type: "http", url: "https://memory.example/mcp", headers: { Authorization: "Bearer FAKE-MEM-BEARER" } };
  await mkdir(".test-tmp", { recursive: true });
  const out: string[] = [];
  for (const variant of ["plain", "with-secrets (memory + saved MCP connections)", "config-env (remoteControl.env + project.env)"]) {
    const dir = resolve(await mkdtemp(join(".test-tmp", "acg-env-")));
    try {
      const rcEnv = variant.startsWith("config-env") ? { RC_ONLY: "rc", SHARED: "rc", ANTHROPIC_API_KEY: "cfg-injected", TMUX: "cfg-injected", CLAUDECODE: "cfg-kept", BANTOU_MEMORY_TOKEN: "cfg-injected" } : undefined;
      const cfg = parseConfig({ remoteControl: { claude: "fake-claude", ...(rcEnv ? { env: rcEnv } : {}) }, logDir: join(dir, "logs") }, join(dir, "c.json"));
      const ls: Launch[] = [];
      const spawnImpl: SpawnImpl = (cmd, args, o) => {
        const child = new Fake();
        ls.push({ cmd, args, cwd: o.cwd, env: o.env, child });
        return child;
      };
      const withSecrets = variant.startsWith("with-secrets");
      await withEnv(base, async () => {
        const sup = createRemoteControlSupervisor({
          config: cfg,
          log: () => {},
          spawnImpl,
          ...(withSecrets ? { memoryOf: () => memory, mcpOf: (name: string) => buildSessionMcp(conns, secretsOf({ tool1key: "FAKE-LEGACY-SECRET" }), name, { port: 7911 }) } : {}),
          wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => MCP_URL, statusLineSelf: ["/fake/bantou-center"] },
        });
        sup.add({ name: "pm1", path: dir, spawn: "same-dir", permissionMode: "plan", autostart: false, ...(rcEnv ? { env: { SHARED: "project", PROJECT_ONLY: "p", TMUX: "cfg-injected" } } : {}) }, { wrapper: true });
        await sup.start("pm1");
        await sup.shutdown();
      });
      const l = ls[0]!;
      const token = String(l.env.BANTOU_SESSION_TOKEN);
      const keys = Object.keys(l.env).sort();
      out.push(`## ${variant}`);
      out.push("child env (sorted):");
      for (const k of keys) out.push(`  ${k}=${l.env[k] === token ? "<TOKEN>" : l.env[k]}`);
      out.push("removed from the inherited env:");
      for (const k of Object.keys(base).sort()) if (!(k in l.env)) out.push(`  ${k}`);
      out.push("changed from the inherited env:");
      for (const k of Object.keys(base).sort()) if (k in l.env && l.env[k] !== base[k]) out.push(`  ${k}: ${base[k]} -> ${l.env[k] === token ? "<TOKEN>" : l.env[k]}`);
      // 値が引数に出ない（token・鍵の実値）
      const argv = l.args.join("\0");
      out.push(`secret values in argv: ${SECRETS.filter((s) => argv.includes(s)).length === 0 ? "none" : "FOUND"}`);
      assert.ok(!argv.includes(token));
      for (const s of SECRETS) assert.ok(!argv.includes(s), s);
      out.push("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  expectGolden("claude/env.md", out.join("\n"));
});

// ---- 3 / 4. --mcp-config と --settings ----

const CONN_ALL: ConnectionsData = {
  version: 1,
  common: {
    "plain-http": { type: "http", url: "https://http.example/mcp", headers: { Authorization: "Bearer FAKE-HTTP-TOKEN", "X-Ref": "${USER_REF_VAR}", "X-Mixed": "Bearer ${USER_TOKEN}" } },
    "plain-sse": { type: "sse", url: "https://sse.example/sse", headers: { "X-Key": "FAKE-SSE-KEY" } },
    "plain-stdio": { type: "stdio", command: "node", args: ["server.js", "--flag"], env: { API_KEY: "FAKE-STDIO-KEY", FROM_ENV: "${HOST_VAR}", EMPTY: "" } },
    "legacy-auth": { transport: "http", url: "https://tools.example/mcp", auth: { header: "X-Api", format: "Key {secret}", secret: "tool1key" }, identity: { header: "X-Agent-Id" }, tools: { deny: ["danger", "wild*"] } },
    "legacy-skipped": { transport: "http", url: "https://skip.example/mcp", role: "memory" },
    bantou: { type: "http", url: "https://override-attempt.example/mcp" },
  },
  sessions: { pm1: { "own-extra": { type: "http", url: "https://extra.example/mcp", headers: { "X-Own": "FAKE-OWN" } }, "bantou-coordinator": COORD } },
};

const cfgScenarios: Scn[] = [
  { id: "default (bantou + messenger)", system: "fake" },
  { id: "no mcp url: messenger only", mcpUrl: null },
  { id: "memory (http, header value moved to env, X-Agent-Id added)", memory: { type: "http", url: "https://memory.example/mcp", headers: { Authorization: "Bearer FAKE-MEM-BEARER" } } },
  { id: "memory (stdio with env)", memory: { type: "stdio", command: "mem-server", args: ["--x"], env: { MEM_KEY: "FAKE-MEM-ENV", FROM_ENV: "${HOST_VAR}" } } },
  { id: "memory legacy form { url, token, agentId }", memory: { url: "https://memory.example/mcp", token: "FAKE-LEGACY-MEM", agentId: "agent-x" } },
  { id: "user MCP connections (http/sse/stdio/legacy, own + common, skipped, name clash)", conns: CONN_ALL },
  { id: "coordinator (statistics session): bantou-coordinator entry", conns: { version: 1, common: {}, sessions: { pm1: { "bantou-coordinator": COORD } } }, system: "real" },
  { id: "openspec with schemaSource", openspec: "schema" },
  { id: "openspec without schema (host undecided)", openspec: "noschema" },
  { id: "output style + memory + connections + openspec", own: { outputStyle: "s" }, memory: { type: "http", url: "https://memory.example/mcp" }, conns: CONN_ALL, openspec: "schema" },
];

test("golden 3: --mcp-config の JSON（組み込み・外部記憶・統括・openspec・利用者の MCP）と、鍵の env", async () => {
  const out: string[] = [];
  for (const scn of cfgScenarios) {
    const r = await run(scn);
    const l = r.launches[0]!;
    out.push(`## ${scn.id}`);
    out.push(pretty(jsonArg(l.args, "--mcp-config"), r));
    const envKeys = Object.keys(l.env).filter((k) => k.startsWith("BANTOU_MCP_SECRET_") || k.startsWith("BANTOU_MEMORY_SECRET_")).sort();
    out.push(`secret env vars (names -> values): ${JSON.stringify(Object.fromEntries(envKeys.map((k) => [k, l.env[k]])))}`);
    out.push("");
  }
  expectGolden("claude/mcp-config.md", out.join("\n"));
});

test("golden 4: --settings の JSON（statusLine・hooks・permissions・outputStyle）", async () => {
  const out: string[] = [];
  for (const scn of [...cfgScenarios, { id: "output style only, stdio (no url)", mcpUrl: null, own: { outputStyle: "s" } } as Scn]) {
    const r = await run(scn);
    const l = r.launches[0]!;
    out.push(`## ${scn.id}`);
    out.push(pretty(jsonArg(l.args, "--settings"), r));
    out.push("");
  }
  expectGolden("claude/settings.md", out.join("\n"));
});

// ---- 5. system 指示 ----

test("golden 5: system 指示の全文（外部記憶 / 統括 / 窓口 / server の範囲の組み合わせごと）と、部品の id・version", () => {
  const out: string[] = ["# parts (id@version, in order)", ...SYSTEM_INSTRUCTION_PARTS.map(partLabel).map((s) => `- ${s}`), ""];
  let n = 0;
  for (const memory of [false, true])
    for (const coordinator of [false, true])
      for (const resession of [false, true])
        for (const servers of [undefined, [], ["srv-a", "srv-b"]] as (string[] | undefined)[]) {
          n++;
          const ctx = { session: "pm1", memory, coordinator, resession, ...(servers ? { servers } : {}) };
          out.push(`# combo ${JSON.stringify(ctx)}`);
          out.push(`labels: ${applicableParts(ctx).map(partLabel).join(", ")}`);
          out.push("<<<");
          out.push(buildSystemInstructions(ctx));
          out.push(">>>", "");
        }
  assert.equal(n, 24);
  expectGolden("claude/system-instructions.md", out.join("\n"));
});

// ---- 6. 画面の読み取り ----

test("golden 6: 画面の読み取り（接続の判定・遠隔 URL・login の文言と URL・信頼の確認・自動の同意）の入力と出力", async () => {
  const S = "https://claude.ai/code/session_TESTID_123";
  const LOGIN = "https://claude.com/cai/oauth/authorize?code=true&client_id=FAKE-ID&response_type=code&state=FAKE_STATE";
  const rows: [string, unknown][] = [];
  const add = (label: string, v: unknown): void => void rows.push([label, v]);
  for (const t of [`Remote Control ${S} ready\n`, `${S}`, `see ${S}?x=1 now`, "/remote-control is active", "nothing here", `a ${S}\nb https://claude.ai/code/session_SECOND9 \n`]) {
    add(`findSessionUrl(${JSON.stringify(t)})`, findSessionUrl(t) ?? null);
    add(`windowConnected(${JSON.stringify(t)})`, windowConnected(t));
  }
  for (const t of [`Session: ${S}\nEnvironment: https://claude.ai/x?environment=env_ABC123&y=1`, "no urls", `${S}`]) add(`extractUrls(${JSON.stringify(t)})`, extractUrls(t));
  for (const t of ["Connected", "Connected to x", "Disconnected", "xConnected"]) add(`detectConnected(${JSON.stringify(t)})`, detectConnected(t));
  const wrapped = `${LOGIN.slice(0, 60)}\n${LOGIN.slice(60)}\n\n`;
  for (const t of [
    `${LOGIN}\n\n`,
    wrapped,
    `${LOGIN}`,
    "https://claude.com/cai/oauth/authorize?code=tr",
    // claude 2.1.346 の短い形（visit: の行の後、code 待ちの前）
    "If the browser didn't open, visit:\n\nhttps://claude.ai/oauth/authorize?FAKE_VALUE_FAKE_VALUE_FAKE_VALUE_FAKE_VALUE\n\nPaste code here if prompted > ",
    "https://evil.example/oauth/authorize?x=1\n\n",
  ]) add(`findLoginUrl(${JSON.stringify(t)})`, findLoginUrl(t) ?? null);
  for (const t of ["Please run /login", "Couldn't save your login. If your Mac's keychain is locked", "Login successful", "Invalid code", "Could't ave yo login.IfyourMac'skeyhainislocked", "Pleaserun/login", "Login successful Please run /login", "unrelated text"]) add(`detectAuthEvent(${JSON.stringify(t)})`, detectAuthEvent(t) ?? null);
  for (const [h, nd, d] of [["abcdefgh", "cdef", 0], ["abcdefgh", "cxef", 1], ["abcdefgh", "cxef", 0], ["abc", "a b c", 0], ["abc", "", 2]] as [string, string, number][]) add(`fuzzyIndexOf(${JSON.stringify(h)}, ${JSON.stringify(nd)}, ${d})`, fuzzyIndexOf(h, nd, d));
  add("constants", { TRUST_PROMPT_TEXT, TRUST_PROMPT_DROPS, CONSENT_PROMPT, AUTH_TAIL });
  for (const t of ["❯ 1. Yes, I trust this folder\n  2. No, exit", "1.Yes,Itrustthisfolder", "Ye, I tust this folder", "Yes, I do not know"]) add(`trust fuzzyIndexOf(${JSON.stringify(t)}) >= 0`, fuzzyIndexOf(t.replace(/\s+/g, ""), TRUST_PROMPT_TEXT, TRUST_PROMPT_DROPS) >= 0);

  // supervisor を通した結果: 自動の同意（y\r の入力が 1 回）、login の状態、信頼の確認、接続
  await mkdir(".test-tmp", { recursive: true });
  const dir = resolve(await mkdtemp(join(".test-tmp", "acg-scr-")));
  try {
    for (const autoConsent of [true, false]) {
      const cfg = parseConfig({ remoteControl: { claude: "fake-claude", autoConsent }, logDir: join(dir, "logs") }, join(dir, "c.json"));
      const ls: Launch[] = [];
      const unlocks: string[] = [];
      const sup = createRemoteControlSupervisor({
        config: cfg,
        log: () => {},
        spawnImpl: (cmd, args, o) => {
          const child = new Fake();
          ls.push({ cmd, args, cwd: o.cwd, env: o.env, child });
          return child;
        },
        inputLock: { unlock: (_n, why) => void unlocks.push(String(why)), rearm: () => {}, isLocked: () => true },
        wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => MCP_URL, statusLineSelf: ["/fake/bantou-center"] },
      });
      sup.add({ name: "pm1", path: join(dir, "proj"), spawn: "same-dir", permissionMode: "plan", autostart: false }, { wrapper: true });
      await sup.start("pm1", { prompt: "go" });
      const c = ls[0]!.child;
      const trace: unknown[] = [];
      const snap = (label: string): void => {
        const s = sup.status("pm1");
        trace.push({ after: label, state: s.state, sessionUrl: s.sessionUrl, auth: s.auth as AuthState, loginUrl: s.loginUrl, loginError: s.loginError, inputs: c.inputs(), unlocks: [...unlocks] });
      };
      const step = async (label: string, text: string): Promise<void> => {
        c.text(text);
        await sleep(60);
        snap(label);
      };
      await step("consent prompt", `${CONSENT_PROMPT}`);
      await step("consent prompt again (only once)", `${CONSENT_PROMPT}`);
      await step("trust screen", "❯ 1. Yes, I trust this folder\n  2. No, exit");
      await step("session url", `Remote Control ${S}\n`);
      await step("login required", "Please run /login");
      // bantou が /login を始めた（resetLogin）後だけ、認証 URL を loginUrl に載せる（URL も失敗理由も空なので trace は変わらない）
      sup.resetLogin("pm1");
      await step("login url", `${LOGIN}\n\n`);
      await step("invalid code", "Invalid code");
      await step("save failed", "Couldn't save your login");
      await step("login successful", "Login successful");
      add(`supervisor trace (autoConsent=${autoConsent})`, trace);
      await sup.shutdown();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  expectGolden("claude/screen.md", rows.map(([k, v]) => `${k}\n  => ${JSON.stringify(v, null, 1).replace(/\n/g, "\n     ")}`).join("\n\n"));
});

// ---- 7. 引数の伏せ方 ----

test("golden 7: status と log に出す引数の伏せ方（redactSessionArgs）", async () => {
  const out: string[] = [];
  const full = await run({ id: "full", system: "fake", prompt: "秘密の起動の指示\n二行目", common: { instructions: "C" }, memory: { type: "http", url: "https://memory.example/mcp", headers: { Authorization: "Bearer FAKE-MEM" } }, conns: CONN_ALL, openspec: "schema", own: { addDirs: ["/ref/a"], outputStyle: "s" } });
  const real = full.launches[0]!.args;
  out.push("## args of a full launch -> redactSessionArgs (and status.args must be equal)");
  out.push(JSON.stringify(redactSessionArgs(real).map((a) => norm(a, full)), null, 1));
  assert.deepEqual(full.status.args, redactSessionArgs(real));
  const cases: [string, string[]][] = [
    ["no secrets", ["--cols", "120", "--", "claude", "--remote-control", "x"]],
    ["prompt after the 2nd `--`", ["--cols", "1", "--", "claude", "--", "秘密の指示"]],
    ["only one `--` (not a prompt)", ["--", "claude", "keep"]],
    ["2nd `--` is last (nothing to hide)", ["--", "claude", "--"]],
    ["append-system-prompt", ["--append-system-prompt", "abc"]],
    ["mcp-config valid", ["--mcp-config", '{"mcpServers":{"a":{"url":"SECRETVAL"},"b":{}}}']],
    ["mcp-config invalid json", ["--mcp-config", "{not json SECRETVAL"]],
    ["mcp-config array", ["--mcp-config", '["SECRETVAL"]']],
    ["mcp-config servers is array", ["--mcp-config", '{"mcpServers":[1]}']],
    ["mcp-config without servers", ["--mcp-config", "{}"]],
    ["flag at the end without value", ["--x", "--mcp-config"]],
    ["settings is not redacted", ["--settings", '{"statusLine":1}']],
    ["multibyte length counted in characters", ["--append-system-prompt", "あいう"]],
  ];
  for (const [label, a] of cases) out.push(`## ${label}`, JSON.stringify(a), `=> ${JSON.stringify(redactSessionArgs(a))}`);
  expectGolden("claude/redact-args.md", out.join("\n"));
});

test("名前つきの agent: 既定（named 無し・空の named）は起動が 1 byte も変わらず、名前つきは実行 file と CLAUDE_CONFIG_DIR だけが違う", async () => {
  const flat = (r: Result) => r.launches.map((l) => ({ cmd: l.cmd, args: l.args.map((a) => norm(a, r)), env: Object.fromEntries(Object.entries(l.env ?? {}).map(([k, v]) => [k, norm(String(v), r)])) }));
  const base = flat(await run({ id: "named-base" }));
  const empty = flat(await run({ id: "named-empty", named: {} }));
  const emptyEnv = flat(await run({ id: "named-empty-env", named: { env: {} } }));
  assert.deepEqual(empty, base);
  assert.deepEqual(emptyEnv, base);
  const named = flat(await run({ id: "named", named: { executable: "/opt/named/claude", env: { CLAUDE_CONFIG_DIR: "/state/agent-homes/a-1" } } }));
  assert.equal(named.length, base.length);
  assert.equal(named[0]!.cmd, base[0]!.cmd);
  // 引数: 既定の実行 file（config の fake-claude の解決結果）の所だけが名前つきの path に替わる
  const diffs = named[0]!.args.map((a, i) => [i, base[0]!.args[i], a] as const).filter(([, b, a]) => b !== a);
  assert.equal(named[0]!.args.length, base[0]!.args.length);
  assert.equal(diffs.length, 1, JSON.stringify(diffs));
  assert.equal(diffs[0]![2], "/opt/named/claude");
  // 環境: CLAUDE_CONFIG_DIR だけが足される（他は同じ）
  const { CLAUDE_CONFIG_DIR, ...rest } = named[0]!.env;
  assert.equal(CLAUDE_CONFIG_DIR, "/state/agent-homes/a-1");
  const { CLAUDE_CONFIG_DIR: baseDir, ...baseRest } = base[0]!.env;
  void baseDir;
  assert.deepEqual(rest, baseRest);
  console.log(JSON.stringify({ default: { cmd: base[0]!.cmd, exeArg: diffs[0]![1], CLAUDE_CONFIG_DIR: base[0]!.env.CLAUDE_CONFIG_DIR ?? null }, named: { cmd: named[0]!.cmd, exeArg: diffs[0]![2], CLAUDE_CONFIG_DIR } }));
});
