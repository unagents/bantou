import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildCodexArgs } from "../src/agents/codex/launch.js";
import { toCodexMcp } from "../src/agents/codex/mcp.js";
import { composeInstructions } from "../src/project-settings.js";
import { SESSION_INSTRUCTIONS_MAX } from "../src/config.js";
import { MAX_ARG_BYTES_LINUX } from "../src/startup-prompt.js";
import { createMcpSource } from "../src/mcp-source.js";
import type { LaunchInput } from "../src/agents/types.js";
import { testTmp } from "./helpers/test-tmp.js";

const here = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(testTmp(), ".work-review-"));
after(() => rmSync(work, { recursive: true, force: true }));

describe("mcp-source: agent-sessions.json の状態と claude の session", () => {
  const setup = (agent: string | null) => {
    const d = mkdtempSync(join(work, "d-"));
    writeFileSync(join(d, "center-settings.json"), JSON.stringify({ mcpServers: { c: { command: "x" } } }));
    writeFileSync(join(d, "sessions.json"), JSON.stringify([{ name: "cl", settings: { mcpServers: { a: { command: "a" } } } }]));
    if (agent !== null) writeFileSync(join(d, "agent-sessions.json"), agent);
    return createMcpSource(join(d, "center-settings.json"), [join(d, "sessions.json"), join(d, "agent-sessions.json")]);
  };
  it("file が無い・空の配列: claude の session の設定は今までどおり読める", () => {
    for (const a of [null, "[]"]) {
      const s = setup(a)();
      assert.ok(s);
      assert.ok(s.sessions.has("cl"));
      assert.equal(s.agentFileUnreadable, undefined);
    }
  });
  it("agent-sessions.json が壊れていても、claude の session の設定は読める（codex の分だけ無い）", () => {
    for (const a of ["{broken", "", "{}"]) {
      const s = setup(a)();
      assert.ok(s, JSON.stringify(a));
      assert.ok(s.sessions.has("cl"));
      assert.equal(s.agentFileUnreadable, true);
    }
  });
  it("sessions.json が壊れた時は従来どおり全体が無い扱い", () => {
    const d = mkdtempSync(join(work, "d-"));
    writeFileSync(join(d, "center-settings.json"), "{}");
    writeFileSync(join(d, "sessions.json"), "{broken");
    assert.equal(createMcpSource(join(d, "center-settings.json"), [join(d, "sessions.json"), join(d, "agent-sessions.json")])(), undefined);
  });
});

describe("codex の起動の引数（追加指示・env_vars）", () => {
  const input = (over: Partial<LaunchInput>): LaunchInput =>
    ({ session: "s", cwd: "/w", mode: { kind: "new" }, mcp: {}, secretEnv: {}, home: { id: "default", env: {}, dir: "/h" }, cols: 80, rows: 24, host: { hookUrl: () => null, log: () => {} }, ...over }) as LaunchInput;
  it("center 共通と session の追加指示（上限いっぱい・全角）と system 指示を入れても、Linux の 1 引数の上限（128KiB）に収まる", () => {
    const big = "あ".repeat(SESSION_INSTRUCTIONS_MAX);
    const user = composeInstructions({ instructions: big } as never, { instructions: big } as never);
    const { args } = buildCodexArgs(input({ userInstructions: user, systemInstructions: "s".repeat(8000) }), {});
    const dev = args.find((a) => a.startsWith("developer_instructions=")) as string;
    assert.ok(Buffer.byteLength(dev) < MAX_ARG_BYTES_LINUX, String(Buffer.byteLength(dev)));
  });
  it("鍵の無い stdio の server に env_vars は付かない。鍵の値は引数に出ない", () => {
    const r = toCodexMcp({ plain: { command: "srv", args: ["a"] }, lit: { command: "srv", env: { LIT: "LITERAL-qq" } }, k: { command: "srv", env: { T: "${BANTOU_MCP_SECRET_0}" } } } as never, { BANTOU_MCP_SECRET_0: "VALUE-xyz" });
    const v = (n: string) => r.servers.find((s) => s.name === n)?.value ?? "";
    assert.doesNotMatch(v("plain"), /env_vars/);
    assert.ok(!v("lit").includes("LITERAL-qq"), "env の値は引数に出ない");
    assert.match(v("k"), /env_vars=\["BANTOU_MCP_SECRET_0"\]/);
    for (const s of r.servers) assert.ok(!s.value.includes("VALUE-xyz"));
  });
});
