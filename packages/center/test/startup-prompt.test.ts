import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { buildWrapperArgs, redactSessionArgs } from "../src/agents/claude/launch.js";
import { canPassPromptAsArg, MAX_ARG_BYTES_LINUX } from "../src/startup-prompt.js";
import { lineMatchesPrompt, snapshotTranscripts, transcriptDir, watchPromptSent } from "../src/agents/claude/transcript.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

let root: string;
beforeEach(async () => {
  await mkdir(".test-tmp", { recursive: true });
  root = await mkdtemp(join(".test-tmp", "sp-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const base = { claudePath: "claude", name: "s", permissionMode: "plan", mcpConfig: null };
const userLine = (content: unknown, type = "user"): string => `${JSON.stringify({ type, message: { role: "user", content } })}\n`;

// ---- 引数の並び ----

test("引数: 指示ありは最後に `-- 指示文`。resume ありでも --continue の後ろ。無ければ付かない", () => {
  const plain = buildWrapperArgs({ ...base, resume: false });
  assert.equal(plain.filter((a) => a === "--").length, 1);
  const withP = buildWrapperArgs({ ...base, resume: false, prompt: "やれ" });
  assert.deepEqual(withP.slice(-2), ["--", "やれ"]);
  assert.equal(withP.filter((a) => a === "--").length, 2);
  const both = buildWrapperArgs({ ...base, resume: true, prompt: "やれ" });
  assert.deepEqual(both.slice(-3), ["--continue", "--", "やれ"]);
  // wrapper の最初の `--` は先頭側（program の前）に 1 つだけ在り、指示はその後ろ
  assert.ok(both.indexOf("--") < both.indexOf("claude"));
  assert.equal(buildWrapperArgs({ ...base, resume: true, prompt: "" }).includes("--continue"), true);
});

test("引数: `-` で始まる文・改行・`/` で始まる文はそのまま 1 つの引数", () => {
  for (const p of ["-rf を試せ", "a\nb\n", "/compact 風", "--"]) {
    const a = buildWrapperArgs({ ...base, resume: false, prompt: p });
    assert.equal(a[a.length - 1], p);
    assert.equal(a[a.length - 2], "--");
  }
});

// ---- 本文を出さない ----

test("redact: 指示文の本文は文字数だけ。他の引数は今まで通り", () => {
  const a = buildWrapperArgs({ ...base, resume: true, prompt: "秘密の指示\n二行目", appendSystemPrompt: "sys" });
  const shown = redactSessionArgs(a);
  assert.ok(!shown.join(" ").includes("秘密の指示"));
  assert.deepEqual(shown.slice(-2), ["--", "<9 文字>"]);
  assert.ok(shown.includes("<3 文字>")); // append-system-prompt
  const none = buildWrapperArgs({ ...base, resume: false });
  assert.deepEqual(redactSessionArgs(none), none);
});

// ---- 長さ ----

test("長さ: byte で数える（日本語は 3 byte）。Linux は 131072 未満、macOS は約 1MB まで", () => {
  const ok = "あ".repeat(Math.floor((MAX_ARG_BYTES_LINUX - 1) / 3)); // 131070 byte
  assert.equal(canPassPromptAsArg(ok, "linux"), true);
  assert.equal(canPassPromptAsArg("あ".repeat(Math.ceil(MAX_ARG_BYTES_LINUX / 3)), "linux"), false); // 文字数は 4.4 万でも byte は超える
  assert.equal(canPassPromptAsArg("a".repeat(MAX_ARG_BYTES_LINUX), "linux"), false);
  assert.equal(canPassPromptAsArg("a".repeat(MAX_ARG_BYTES_LINUX - 1), "linux"), true);
  assert.equal(canPassPromptAsArg("a".repeat(MAX_ARG_BYTES_LINUX), "darwin"), true);
  assert.equal(canPassPromptAsArg("あ".repeat(300_000), "darwin"), false);
});

// ---- 検知 ----

test("行の判定: content は文字列と block の配列（text）の両方。type が user 以外・本文が違う・壊れた行は不一致", () => {
  assert.equal(lineMatchesPrompt(userLine("指示"), "指示"), true);
  assert.equal(lineMatchesPrompt(userLine([{ type: "text", text: "指" }, { type: "text", text: "示" }]), "指示"), true);
  assert.equal(lineMatchesPrompt(userLine([{ type: "tool_result", content: "指示" }]), "指示"), false);
  assert.equal(lineMatchesPrompt(userLine("指示", "assistant"), "指示"), false);
  assert.equal(lineMatchesPrompt(userLine("別の文"), "指示"), false);
  assert.equal(lineMatchesPrompt('{"type":"user","message":{"content":"指示', "指示"), false);
});

function watch(prompt: string, before = snapshotTranscripts(root)) {
  const seen: number[] = [];
  const w = watchPromptSent({ dir: root, prompt, before, onSeen: () => seen.push(1), intervalMs: 20 });
  return { w, seen };
}

test("検知: 既存 file への追記を見つける。控えた分より前の同じ文では反応しない", async () => {
  await writeFile(join(root, "a.jsonl"), userLine("指示"));
  const { w, seen } = watch("指示");
  await sleep(100);
  assert.equal(seen.length, 0);
  await appendFile(join(root, "a.jsonl"), userLine("指示"));
  await until(() => seen.length === 1);
  await sleep(100);
  assert.equal(seen.length, 1); // 1 回だけ
  w.stop();
});

test("検知: 新しい file を見つける", async () => {
  const { w, seen } = watch("指示\n二行目");
  await writeFile(join(root, "new.jsonl"), userLine("指示\n二行目"));
  await until(() => seen.length === 1);
  w.stop();
});

test("検知: 同じ dir の別の session の行（本文が違う）には反応しない", async () => {
  const { w, seen } = watch("指示");
  await writeFile(join(root, "other.jsonl"), userLine("他の session の入力"));
  await sleep(120);
  assert.equal(seen.length, 0);
  await appendFile(join(root, "other.jsonl"), userLine([{ type: "text", text: "指示" }]));
  await until(() => seen.length === 1);
  w.stop();
});

test("検知: 途中で切れた行は、続きが書かれてから判定する", async () => {
  const { w, seen } = watch("指示");
  const full = userLine("指示");
  const cut = Buffer.from(full).subarray(0, 30);
  await writeFile(join(root, "a.jsonl"), Buffer.concat([Buffer.from(userLine("別")), cut])); // 完結した行 + 切れた行
  await sleep(120);
  assert.equal(seen.length, 0);
  await appendFile(join(root, "a.jsonl"), Buffer.from(full).subarray(30));
  await until(() => seen.length === 1);
  w.stop();
});

test("検知: 止めた後は読まない（追記しても onSeen が呼ばれない）", async () => {
  const { w, seen } = watch("指示");
  w.stop();
  await writeFile(join(root, "a.jsonl"), userLine("指示"));
  await sleep(150);
  assert.equal(seen.length, 0);
});

test("検知: dir が後から作られても見つける。transcriptDir は設定 dir と cwd から作る", async () => {
  assert.equal(transcriptDir("/a/b.c", { CLAUDE_CONFIG_DIR: "/cfg" }), "/cfg/projects/-a-b-c");
  const dir = join(root, "later");
  const seen: number[] = [];
  const w = watchPromptSent({ dir, prompt: "x", before: snapshotTranscripts(dir), onSeen: () => seen.push(1), intervalMs: 20 });
  await sleep(60);
  await mkdir(dir);
  await writeFile(join(dir, "a.jsonl"), userLine("x"));
  await until(() => seen.length === 1);
  w.stop();
});

test("検知: file が作り直されて小さくなっても、頭から読み直す", async () => {
  await writeFile(join(root, "a.jsonl"), userLine("x".repeat(500)));
  const { w, seen } = watch("指示");
  await sleep(60);
  await writeFile(join(root, "a.jsonl"), userLine("指示"));
  await until(() => seen.length === 1);
  w.stop();
});
