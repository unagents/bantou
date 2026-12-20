/**
 * claude の stream の driver（src/conversation/claude-stream-driver.ts、計画の単位 B2）の test。
 * 本物の claude は起こさない。偽の claude（test/fixtures/fake-claude-stream.mjs）を node で起こす。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { LineSplitter, classifyRawLine, startClaudeStream, type ClaudeStreamDriverOptions } from "../../../src/plugins/claude/stream-driver.ts";
import { buildClaudeStreamArgs } from "../../../src/plugins/claude/stream-args.ts";
import type { ClassifiedStreamLine } from "../../../src/plugins/claude/stream-types.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-stream.mjs", import.meta.url));

function run(mode: string, extra: Partial<ClaudeStreamDriverOptions> = {}) {
  const lines: ClassifiedStreamLine[] = [];
  const logs: string[] = [];
  const d = startClaudeStream({
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: mode, CLAUDE_CODE_CHILD_SESSION: "1" },
    onLine: (l) => lines.push(l),
    log: (m) => logs.push(m),
    ...extra,
  });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => {
    const t = setInterval(() => {
      if (d.exited) {
        clearInterval(t);
        r(d.exited);
      }
    }, 10);
  });
  return { d, lines, logs, exit };
}

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("buildClaudeStreamArgs: stream の形の引数と任意の引数", () => {
  assert.deepEqual(buildClaudeStreamArgs({}), [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-prompt-tool", "stdio",
  ]);
  const a = buildClaudeStreamArgs({ resume: "abc", model: "opus", appendSystemPrompt: "sys", pluginDirs: ["/p1", "/p2"], mcpConfig: "{}", settings: "{\"a\":1}", permissionMode: "default" });
  assert.deepEqual(a.slice(9), ["--permission-mode", "default", "--resume", "abc", "--model", "opus", "--append-system-prompt", "sys", "--plugin-dir", "/p1", "--plugin-dir", "/p2", "--mcp-config", "{}", "--settings", "{\"a\":1}"]);
});

test("LineSplitter・classifyRawLine: chunk をつなぎ、壊れた行は unknown", () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push("{\"a\""), []);
  assert.deepEqual(s.push(":1}\n{\"b\":2}\n{\"c\""), ["{\"a\":1}", "{\"b\":2}"]);
  assert.deepEqual(s.flush(), ["{\"c\""]);
  assert.equal(classifyRawLine("  "), undefined);
  assert.deepEqual(classifyRawLine("{oops"), { kind: "unknown", line: { type: undefined, raw: "{oops" } });
  assert.equal(classifyRawLine(JSON.stringify({ type: "result", subtype: "success" }))?.kind, "result");
});

test("行の往復: stdin へ書いた行に偽の claude が返し、stdin を閉じると code 0 で終わる", async () => {
  const exits: unknown[] = [];
  const { d, lines } = run("echo", { onExit: (e) => exits.push(e) });
  await until(() => lines.length >= 1);
  assert.equal(lines[0].kind, "system");
  const init = lines[0].line as unknown as { argv: string[]; childMarker: string | null };
  assert.deepEqual(init.argv, buildClaudeStreamArgs({}));
  assert.equal(init.childMarker, null, "親の session の印は子へ渡さない");
  assert.equal(d.send({ type: "user", message: { role: "user", content: "hi" } }), true);
  await until(() => lines.length >= 2);
  assert.equal(lines[1].kind, "assistant");
  assert.equal((lines[1].line as { message: { content: { text: string }[] } }).message.content[0].text, "echo:hi");
  const e = await d.stop();
  assert.deepEqual(e, { code: 0, signal: null });
  assert.equal(lines.at(-1)?.kind, "result");
  assert.deepEqual(exits, [{ code: 0, signal: null }]);
  assert.equal(d.send({ x: 1 }), false, "止めた後は書けない");
});

test("chunk の分かれ・壊れた行・改行の無い最後の行・stderr の本文を log に出さない", async () => {
  const { lines, logs, exit } = run("split");
  assert.deepEqual(await exit, { code: 0, signal: null });
  await until(() => lines.length >= 4);
  assert.deepEqual(lines.map((l) => l.kind), ["system", "unknown", "unknown", "result"]);
  assert.deepEqual(lines[1].line, { type: undefined, raw: "{not json" });
  assert.equal(lines[2].line.type, "mystery");
  assert.ok(!logs.some((m) => m.includes("secret-stderr-body")));
  assert.ok(logs.some((m) => /stderr: \d+ bytes/.test(m)));
});

test("停止: stdin を閉じても終わらなければ SIGTERM", async () => {
  const { d, lines } = run("hang", { closeGraceMs: 100, killGraceMs: 2000 });
  await until(() => lines.length >= 1);
  assert.deepEqual(await d.stop(), { code: null, signal: "SIGTERM" });
});

test("停止: SIGTERM も無視すれば SIGKILL", async () => {
  const { d, lines } = run("stubborn", { closeGraceMs: 100, killGraceMs: 200 });
  await until(() => lines.length >= 1);
  assert.deepEqual(await d.stop(), { code: null, signal: "SIGKILL" });
});

test("停止: stdin が先に壊れても（EPIPE）SIGTERM の timer は仕掛けられ、stop が解ける", async () => {
  const { d, lines } = run("epipe", { closeGraceMs: 100, killGraceMs: 2000 });
  await until(() => lines.length >= 1);
  // 閉じた stdin へ書き、EPIPE を起こす
  for (let i = 0; i < 50 && d.send({ type: "user", message: { content: "x".repeat(1000) } }); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(d.send({ type: "user" }), false);
  assert.deepEqual(await d.stop(), { code: null, signal: "SIGTERM" });
});

test("終わりは stdout を読み終えた後: leader の exit の後に届く最後の result も onExit より前に渡す", async () => {
  let atExit = -1;
  const { lines, exit } = run("late", { onExit: () => (atExit = lines.length) });
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(atExit, 2);
  assert.equal(lines[1]?.kind, "result");
});

test("leader が先に終わっても、stop で子の process group（孫）に signal が届く", async () => {
  const { d, lines, exit } = run("orphan");
  await exit;
  const g = (lines[0]?.line as { grandchild?: number }).grandchild!;
  assert.equal(typeof g, "number");
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(alive(g), true);
  await d.stop();
  await until(() => !alive(g));
});

test("子の異常終了: code を知らせる", async () => {
  const exits: unknown[] = [];
  const { d, lines, exit } = run("crash", { onExit: (e) => exits.push(e) });
  assert.deepEqual(await exit, { code: 3, signal: null });
  assert.equal(lines[0]?.kind, "system");
  assert.deepEqual(exits, [{ code: 3, signal: null }]);
  assert.deepEqual(await d.stop(), { code: 3, signal: null });
});

test("起動の失敗: 無い実行ファイルは onError と onExit", async () => {
  const errs: Error[] = [];
  const exits: unknown[] = [];
  const d = startClaudeStream({ claudePath: "./no-such-claude-binary", cwd: process.cwd(), env: {}, onLine: () => {}, onError: (e) => errs.push(e), onExit: (e) => exits.push(e) });
  await until(() => exits.length === 1);
  assert.equal(errs.length, 1);
  assert.deepEqual(await d.stop(), { code: null, signal: null });
});
