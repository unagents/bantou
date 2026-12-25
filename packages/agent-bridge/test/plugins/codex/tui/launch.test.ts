// codex の端末の道の起動の組み立ての test（center の agents-codex-launch.test.ts から移した。期待と golden は変えない）。
// center の物（`${VAR}` の展開・server 名の規則・指示の長さの検査）は、center の実装と同じ中身の test 用の写しを渡す。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { toCodexMcp } from "../../../../src/plugins/codex/mcp.ts";
import { CODEX_STOP, createCodexTuiLaunch, guardPrompt, type TuiLaunchInput } from "../../../../src/plugins/codex/tui/index.ts";

type LaunchInput = TuiLaunchInput;
const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "golden");
function expectGolden(rel: string, actual: string): void {
  const path = join(GOLDEN_DIR, rel);
  const text = actual.endsWith("\n") ? actual : `${actual}\n`;
  if (process.env.BANTOU_UPDATE_GOLDEN === "1") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return;
  }
  assert.ok(existsSync(path), `golden が無い: ${rel}`);
  assert.equal(text, readFileSync(path, "utf8"), `golden と違う: ${rel}`);
}
// center の mcp-server-def.ts・startup-prompt.ts の写し
const expandEnvRefs = (s: string, env: Record<string, string | undefined>): string => s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, def: string | undefined) => env[name] ?? def ?? "");
const canPassPromptAsArg = (prompt: string, platform: NodeJS.Platform): boolean => {
  const bytes = Buffer.byteLength(prompt, "utf8");
  return platform === "darwin" ? bytes <= 800_000 : bytes < 131_072;
};
const { buildCodexLaunch } = createCodexTuiLaunch({ toCodexMcp: (m, e) => toCodexMcp(m, e, { expandEnvRefs, serverEntryName: /^[A-Za-z0-9_-]+$/ }), canPassPromptAsArg });

const SECRET = "s3cr3t-VALUE-0123";
const logs: string[] = [];
const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({
  cwd: "/work/dir",
  mode: { kind: "new" },
  mcp: {},
  secretEnv: {},
  home: { env: { CODEX_HOME: "/home/x/.codex" } },
  host: { log: (m) => void logs.push(m) },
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

describe("#126 利用者の codex の設定（sandbox_workspace_write.network_access）", () => {
  it("起動する env の CODEX_HOME の config.toml が true の時だけ、型付きの option に workspaceWriteNetworkAccess が載る", async () => {
    const home = mkdtempSync(join(tmpdir(), "bantou-126-codex-home-"));
    try {
      const none = await buildCodexLaunch(input({ home: { env: { CODEX_HOME: home } } }), { path: "codex" }, {});
      assert.equal(none.options?.kind, "codex");
      assert.equal("workspaceWriteNetworkAccess" in (none.options ?? {}), false);
      writeFileSync(join(home, "config.toml"), "[sandbox_workspace_write]\nnetwork_access = true\n");
      const on = await buildCodexLaunch(input({ home: { env: { CODEX_HOME: home } } }), { path: "codex" }, {});
      assert.equal(on.options?.workspaceWriteNetworkAccess, true);
      assert.equal(on.env.CODEX_HOME, home);
      writeFileSync(join(home, "config.toml"), "[sandbox_workspace_write]\nnetwork_access = false\n");
      const off = await buildCodexLaunch(input({ home: { env: { CODEX_HOME: home } } }), { path: "codex" }, {});
      assert.equal("workspaceWriteNetworkAccess" in (off.options ?? {}), false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
