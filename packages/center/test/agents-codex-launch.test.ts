import { cleanEnv } from "./helpers/center-env.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { wrapperStopArgs, wrapperStopHow } from "../src/agents/stop.js";
import { encodeStop } from "../src/wrapper.js";
import { buildCodexLaunch, CODEX_STOP, guardPrompt } from "../src/agents/codex/launch.js";
import { toCodexMcp } from "../src/agents/codex/mcp.js";
import { parseCodexVersion, resolveCodex, versionAtLeast, type CodexResolveDeps } from "../src/agents/codex/path.js";
import { tomlString } from "../src/agents/codex/toml.js";
import type { LaunchInput } from "../src/agents/types.js";
import { expectGolden } from "./helpers/golden.js";
import { testTmp } from "./helpers/test-tmp.js";

const here = dirname(fileURLToPath(import.meta.url));
let work: string;
let fake: string;
before(() => {
  work = mkdtempSync(join(testTmp(), ".work-codex-"));
  fake = join(work, "codex");
  copyFileSync(join(here, "helpers", "fake-codex.mjs"), fake);
  chmodSync(fake, 0o755);
});
after(() => rmSync(work, { recursive: true, force: true }));

const SECRET = "s3cr3t-VALUE-0123";
const logs: string[] = [];
const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({
  session: "s1",
  cwd: "/work/dir",
  mode: { kind: "new" },
  mcp: {},
  secretEnv: {},
  home: { id: "default", env: { CODEX_HOME: "/home/x/.codex" }, dir: "/home/x/.codex" },
  cols: 120,
  rows: 40,
  host: { hookUrl: () => null, log: (m) => void logs.push(m) },
  ...over,
});
const mcpDefs = (url = "http://127.0.0.1:1/mcp") => ({
  bantou: { type: "http", url, headers: { Authorization: "Bearer ${BANTOU_MCP_SECRET_0}", "X-Agent-Id": "s1", "X-Mixed": "k-${BANTOU_MCP_SECRET_1}-v" } },
  "bantou-messenger": { type: "http", url: "http://127.0.0.1:2/m", headers: { "X-Key": "${BANTOU_MCP_SECRET_1}" } },
  userone: { type: "http", url: "https://example.invalid/x" },
  "my.sse": { type: "sse", url: "https://example.invalid/s" },
  sse1: { type: "sse", url: "https://example.invalid/s" },
  "a-b": { command: "node", args: ["x.js"] },
  a_b: { command: "node" },
  stdio: { command: "srv", args: ["--k"], env: { BANTOU_MCP_SECRET_0: "${BANTOU_MCP_SECRET_0}", TOKEN: "${BANTOU_MCP_SECRET_1}", LIT: "plain", MIX: "p-${BANTOU_MCP_SECRET_1}" } },
});
const secrets = { BANTOU_MCP_SECRET_0: SECRET, BANTOU_MCP_SECRET_1: "other-secret-9" };

describe("codex の起動の組み立て（golden）", () => {
  it("引数の形: 新しい会話・再開（id あり）・指示・! の指示", async () => {
    const exe = { path: "/bin/codex" };
    const base = { mcp: mcpDefs(), secretEnv: secrets, model: "gpt-x", addDirs: ["/ref/a", "/ref/b"], systemInstructions: "sys\n\"q\" true" };
    const cases: Record<string, Partial<LaunchInput>> = {
      new: { ...base },
      "new+prompt": { ...base, startupPrompt: "do it" },
      "new+bang-prompt": { startupPrompt: "!ls -la" },
      "resume+id": { ...base, mode: { kind: "resume", conversationId: "0192-abcd" }, startupPrompt: "go on" },
    };
    let real = "";
    let shown = "";
    for (const [k, v] of Object.entries(cases)) {
      const p = await buildCodexLaunch(input(v), exe, { PATH: "/usr/bin" });
      assert.equal(p.refuse, undefined);
      real += `## ${k}\n${JSON.stringify(p.args, null, 1)}\n`;
      shown += `## ${k}\n${JSON.stringify(p.display, null, 1)}\n`;
    }
    expectGolden("codex/args.md", real);
    expectGolden("codex/display.md", shown);
  });

  it("許可と sandbox を外す引数を使わない / --no-daemon が在る / 指示の無い時は -- も付けない", async () => {
    const p = await buildCodexLaunch(input(), { path: "codex" }, {});
    assert.ok(!p.args.some((a) => a.includes("dangerously") || a === "--yolo" || a.includes("bypass")));
    assert.ok(p.args.includes("--no-daemon") && !p.args.includes("--"));
    assert.deepEqual(p.stop, CODEX_STOP);
    const r = await buildCodexLaunch(input({ mode: { kind: "resume", conversationId: "i1" } }), { path: "codex" }, {});
    assert.deepEqual(r.args.slice(0, 2), ["resume", "i1"]);
  });

  it("! で始まる指示は先頭に空白を 1 つ足す", () => {
    assert.equal(guardPrompt("!rm"), " !rm");
    assert.equal(guardPrompt("a!"), "a!");
  });

  it("鍵の env が BANTOU_ で始まらなければ断る / 長すぎる指示は断る", async () => {
    const a = await buildCodexLaunch(input({ secretEnv: { FOO: "v" } }), { path: "c" }, {});
    assert.match(a.refuse ?? "", /BANTOU_/);
    assert.ok(!JSON.stringify(a).includes('"v"'));
    // 上限は OS ごと（linux は 1 つの引数 128 KiB 未満、darwin は 800,000 byte 以下）。どちらの OS でも、上限の内と外を確かめる
    for (const [platform, ok, over] of [["linux", 100_000, 200_000], ["darwin", 700_000, 900_000]] as const) {
      const fits = await buildCodexLaunch(input({ startupPrompt: "x".repeat(ok) }), { path: "c" }, {}, platform);
      assert.equal(fits.refuse, undefined, `${platform} ${ok}`);
      const b = await buildCodexLaunch(input({ startupPrompt: "x".repeat(over) }), { path: "c" }, {}, platform);
      assert.match(b.refuse ?? "", /長すぎ/, `${platform} ${over}`);
    }
  });
});

describe("MCP の変換", () => {
  it("表どおりに変換し、渡せない物は理由つきで外す", () => {
    const r = toCodexMcp(mcpDefs() as never, secrets);
    const v = (n: string): string => r.servers.find((s) => s.name === n)?.value ?? "";
    assert.match(v("bantou"), /bearer_token_env_var="BANTOU_MCP_SECRET_0"/);
    assert.match(v("bantou"), /env_http_headers=\{"X-Mixed"="BANTOU_CODEX_SECRET_0"\}/);
    assert.equal(r.env.BANTOU_CODEX_SECRET_0, "k-other-secret-9-v");
    assert.match(v("bantou"), /http_headers=\{"X-Agent-Id"="s1"\}/);
    assert.match(v("bantou"), /default_tools_approval_mode="approve"/);
    assert.match(v("bantou-messenger"), /env_http_headers=\{"X-Key"="BANTOU_MCP_SECRET_1"\}/);
    assert.doesNotMatch(v("userone"), /default_tools_approval_mode/);
    // 包みの shell が読む変数（TOKEN の元の BANTOU_MCP_SECRET_1、起こした BANTOU_CODEX_SECRET_n）も env_vars に入る（入れないと空になる）
    assert.match(v("stdio"), /env_vars=\["BANTOU_MCP_SECRET_0","BANTOU_MCP_SECRET_1","BANTOU_CODEX_SECRET_1","BANTOU_CODEX_SECRET_2"\]/);
    assert.match(v("stdio"), /"\/bin\/sh"/);
    assert.match(v("stdio"), /export TOKEN=\\"\$BANTOU_MCP_SECRET_1\\"/);
    assert.equal(r.servers.some((s) => s.name === "sse1" || s.name === "my.sse"), false);
    const why = Object.fromEntries(r.skipped.map((s) => [s.name, s.reason]));
    assert.match(why["sse1"], /http と stdio だけ/);
    assert.match(why["my.sse"], /使えない文字/);
    assert.match(why["a_b"], /重なる/);
    for (const s of r.servers) for (const val of [SECRET, "other-secret-9"]) assert.ok(!s.value.includes(val), s.name);
  });
  it("参照先の環境変数が無い server は外す", () => {
    const r = toCodexMcp({ x: { type: "http", url: "http://h/", headers: { A: "${NOPE}-z" } } }, {});
    assert.equal(r.servers.length, 0);
    assert.match(r.skipped[0].reason, /参照する環境変数が無い/);
  });
  it("TOML の文字列は壊れない形に escape する", () => {
    assert.equal(tomlString('a"b\\c\n\u007f'), '"a\\"b\\\\c\\n\\u007f"');
    assert.equal(tomlString("x\ud800y"), '"x\ufffdy"');
  });
});

describe("偽の codex で確かめる（4.4: 鍵が MCP に届き、引数と log に出ない）", () => {
  it("MCP へ鍵が届く。argv・display・log に値が無い。model の shell から外す filter が在る", async () => {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const srv = createServer((req, res) => {
      seen.push({ ...req.headers });
      res.end("{}");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      logs.length = 0;
      const defs = { bantou: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: "Bearer ${BANTOU_MCP_SECRET_0}", "X-Agent-Id": "s1", "X-Mixed": "k-${BANTOU_MCP_SECRET_1}-v" } } };
      const rec = join(work, "rec.json");
      const plan = await buildCodexLaunch(input({ mcp: defs, secretEnv: secrets, startupPrompt: "hi" }), { path: fake }, { PATH: process.env.PATH, FAKE_CODEX_RECORD: rec });
      await new Promise<void>((resolve, reject) => {
        const c = spawn(plan.command, plan.args, { env: plan.env, stdio: "ignore" });
        c.on("exit", () => resolve());
        c.on("error", reject);
      });
      assert.equal(seen.length, 1);
      assert.equal(seen[0].authorization, `Bearer ${SECRET}`);
      assert.equal(seen[0]["x-agent-id"], "s1");
      assert.equal(seen[0]["x-mixed"], "k-other-secret-9-v");
      const recorded = JSON.parse(readFileSync(rec, "utf8")) as { argv: string[]; env: Record<string, string> };
      assert.equal(recorded.env.BANTOU_MCP_SECRET_0, SECRET);
      assert.ok(recorded.argv.includes("shell_environment_policy.filters={\"BANTOU_*\"=\"exclude\",\"AGENT_MESSENGER_TOKEN\"=\"exclude\",\"CLAUDE_CODE_MESSAGING_TOKEN\"=\"exclude\",\"ANTHROPIC_API_KEY\"=\"exclude\"}"));
      const everywhere = JSON.stringify([recorded.argv, plan.args, plan.display, logs]);
      for (const s of [SECRET, "other-secret-9", "k-other"]) assert.ok(!everywhere.includes(s), `漏れ: ${s}`);
      // 鍵の env は全て filter に掛かる名前
      for (const k of Object.keys({ ...secrets, ...(plan.env as object) })) if (/SECRET/.test(k)) assert.ok(k.startsWith("BANTOU_"));
    } finally {
      srv.close();
    }
  });

  it("起動の引数を偽の codex が受けた形で見る（resume と -C と指示）", async () => {
    const rec = join(work, "rec2.json");
    const plan = await buildCodexLaunch(input({ mode: { kind: "resume", conversationId: "cid-1" }, cwd: work, startupPrompt: "!x" }), { path: fake }, { FAKE_CODEX_RECORD: rec, PATH: process.env.PATH });
    await new Promise<void>((r) => spawn(plan.command, plan.args, { env: plan.env, stdio: "ignore" }).on("exit", () => r()));
    const { argv } = JSON.parse(readFileSync(rec, "utf8")) as { argv: string[] };
    assert.deepEqual(argv.slice(0, 2), ["resume", "cid-1"]);
    assert.equal(argv[argv.indexOf("-C") + 1], work);
    assert.deepEqual(argv.slice(-2), ["--", " !x"]);
  });
});

describe("止め方（4.1: 裏の command が残らない。wrapper を通す）", () => {
  const wrapperPath = process.env.BANTOU_PTY_WRAPPER ?? join(here, "..", "..", "pty-wrapper", "target", "debug", "bantou-pty-wrapper");
  before(() => {
    if (!existsSync(wrapperPath)) {
      const r = spawnSync("cargo", ["build", "--manifest-path", join(here, "..", "..", "pty-wrapper", "Cargo.toml")], { stdio: "inherit" });
      assert.equal(r.status, 0, "wrapper を build できない");
    }
  });
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  /** wrapper 経由で偽の codex を起こし、止め方を実行して、裏の command が生きているかを返す。 */
  const run = async (tag: string, how: (stdin: NodeJS.WritableStream, child: ReturnType<typeof spawn>) => void, wrapperArgs: string[] = []): Promise<{ pid: number; log: string; ms: number }> => {
    const bg = join(work, `bg-${tag}`);
    const logf = join(work, `log-${tag}`);
    const child = spawn(wrapperPath, [...wrapperArgs, "--", fake], { env: { ...cleanEnv({}), FAKE_CODEX_BG: bg, FAKE_CODEX_LOG: logf }, stdio: ["pipe", "pipe", "ignore"] });
    const exited = new Promise((r) => child.on("exit", r));
    let seen = "";
    await new Promise<void>((r) => child.stdout!.on("data", (d) => ((seen += String(d)), seen.includes(Buffer.from("ready").toString("base64").slice(0, 6)) || /"t":"text"/.test(seen) ? r() : undefined)));
    const pid = Number(readFileSync(bg, "utf8"));
    assert.ok(alive(pid));
    const t = Date.now();
    how(child.stdin!, child);
    await exited;
    const ms = Date.now() - t;
    await settle(150);
    return { pid, log: existsSync(logf) ? readFileSync(logf, "utf8") : "", ms };
  };
  const reap = (pid: number): void => {
    try {
      process.kill(pid, "SIGKILL"); // 自分が起こした物だけ片付ける
    } catch {}
  };
  it("LaunchPlan.stop（close-pty）→ stop メッセージ how=close: 裏の command も止まり、端末へは何も書かない", async () => {
    assert.equal(wrapperStopHow(CODEX_STOP), "close");
    const { pid, log, ms } = await run("c", (stdin) => stdin.write(encodeStop(wrapperStopHow(CODEX_STOP))));
    assert.equal(alive(pid), false, "裏の command が残った");
    assert.ok(ms < 3000, `${ms}ms`);
    assert.match(log, /EOF|EIO/);
    assert.ok(!log.includes("SIGTERM") && !log.includes("input:"), `signal・入力は無い: ${log}`);
  });
  it("center が落ちた（wrapper の stdin が閉じた）時も、--stop close なら裏の command が残らない", async () => {
    assert.deepEqual(wrapperStopArgs(CODEX_STOP), ["--stop", "close"]);
    const { pid, log } = await run("e", (stdin) => stdin.end(), wrapperStopArgs(CODEX_STOP));
    assert.equal(alive(pid), false);
    assert.ok(!log.includes("SIGTERM"));
  });
  it("signal の止め方（指定なし）だと裏の command が残る（test が違いを見分けられる事の確認）", async () => {
    assert.equal(wrapperStopHow(undefined), undefined);
    const { pid, log } = await run("s", (stdin) => stdin.write(encodeStop()));
    const left = alive(pid);
    reap(pid);
    assert.ok(log.includes("SIGTERM"));
    assert.equal(left, true);
  });
  it("stdin が閉じた時の既定（--stop 無し）は今のまま SIGTERM で、裏の command が残る", async () => {
    const { pid, log } = await run("n", (stdin) => stdin.end());
    const left = alive(pid);
    reap(pid);
    assert.ok(log.includes("SIGTERM"));
    assert.equal(left, true);
  });
});

describe("実行 file の確かめ", () => {
  const deps = (o: Partial<CodexResolveDeps> & { exes?: string[]; ver?: string; shellOut?: string }): CodexResolveDeps => ({
    exec: async () => o.shellOut ?? "",
    isExecutable: async (p) => (o.exes ?? []).includes(p),
    env: { PATH: "/rel:/usr/x/bin", SHELL: "/bin/sh" },
    home: "/home/u",
    version: async () => o.ver ?? "codex-cli 0.174.0\n",
    ...o,
  });
  const log = (): void => {};
  it("設定 > PATH > login shell の順", async () => {
    assert.deepEqual(await resolveCodex("/cfg/codex", log, deps({ exes: ["/cfg/codex", "/usr/x/bin/codex"] })), { ok: true, path: "/cfg/codex", source: "config", version: "0.174.0" });
    assert.equal((await resolveCodex(undefined, log, deps({ exes: ["/usr/x/bin/codex"] }))) .ok && "PATH", "PATH");
    const l = await resolveCodex(undefined, log, deps({ exes: ["/opt/codex"], shellOut: "/opt/codex\n" }));
    assert.deepEqual(l, { ok: true, path: "/opt/codex", source: "login-shell", version: "0.174.0" });
  });
  it("使えない理由を返す", async () => {
    assert.match((await resolveCodex(undefined, log, deps({}))).ok ? "" : "見つからない", /見つからない/);
    const r = (x: Awaited<ReturnType<typeof resolveCodex>>): string => (x.ok ? "" : x.reason);
    assert.match(r(await resolveCodex("/nope", log, deps({}))), /実行できる file ではない/);
    assert.match(r(await resolveCodex("/c", log, deps({ exes: ["/c"], ver: "codex-cli 0.100.0" }))), /古い/);
    assert.match(r(await resolveCodex("/c", log, deps({ exes: ["/c"], ver: "garbage" }))), /読めない/);
    assert.match(r(await resolveCodex("/c", log, deps({ exes: ["/c"], version: async () => { throw new Error("x"); } }))), /--version/);
  });
  it("版の読み取り", () => {
    assert.equal(parseCodexVersion("codex-cli 0.174.0"), "0.174.0");
    assert.ok(versionAtLeast("0.175.0", "0.174.0") && versionAtLeast("1.0.0", "0.999.9") && !versionAtLeast("0.173.9", "0.174.0"));
  });
  it("偽の codex の --version を実際に実行して読む", async () => {
    const r = await resolveCodex(fake, log);
    assert.equal(r.ok && r.version, "0.174.0");
  });
});

describe("利用者の追加指示（userInstructions）", () => {
  const devOf = (args: string[]): string => {
    const i = args.findIndex((a) => a.startsWith("developer_instructions="));
    return args[i];
  };
  it("developer_instructions に system 指示の後ろ・道具の注意の前で入り、display には本文が出ない", async () => {
    const plan = await buildCodexLaunch(input({ systemInstructions: "SYS-TEXT", userInstructions: "USER-ONLY-TEXT" }), { path: "codex" }, {});
    const v = devOf(plan.args);
    assert.ok(v.indexOf("SYS-TEXT") < v.indexOf("USER-ONLY-TEXT"));
    assert.ok(v.indexOf("USER-ONLY-TEXT") < v.indexOf("bantou の道具は"));
    assert.equal(plan.hasInstructions, true);
    assert.ok(!plan.display.join(" ").includes("USER-ONLY-TEXT"));
  });
  it("指示が無ければ hasInstructions は false", async () => {
    const plan = await buildCodexLaunch(input(), { path: "codex" }, {});
    assert.equal(plan.hasInstructions, false);
  });
});
