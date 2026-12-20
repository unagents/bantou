import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { promptWritten, snapshotTranscripts, watchPromptSent, TRANSCRIPT_HEAD_BYTES } from "../../../src/plugins/claude/transcript.js";
import { DEFAULT_HEAD_BYTES, wasReplaced } from "../../../src/plugins/shared/file-identity.js";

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
  root = await mkdtemp(join(".test-tmp", "tr-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** claude の記録の 1 行目の形。cwd まで同じで、sessionId がその後ろに来る。 */
const CWD = "/home/someone/work/some-project";
const userLine = (prompt: string, sid = "11111111-1111-1111-1111-111111111111", pad = ""): string =>
  `${JSON.stringify({ parentUuid: null, isSidechain: false, userType: "external", cwd: CWD, sessionId: sid, version: "2.1.0", type: "user", message: { role: "user", content: prompt + pad } })}\n`;
const otherLine = (n: number, sid = "11111111-1111-1111-1111-111111111111"): string =>
  `${JSON.stringify({ parentUuid: "x", isSidechain: false, userType: "external", cwd: CWD, sessionId: sid, type: "assistant", message: { role: "assistant", content: "a".repeat(n) } })}\n`;

function watch(prompt: string) {
  const seen: number[] = [];
  const w = watchPromptSent({ dir: root, prompt, before: snapshotTranscripts(root), onSeen: () => seen.push(1), intervalMs: 20 });
  return { w, seen };
}

test("先頭の byte: 別の会話の先頭の行は 64 byte では見分けられず、照らす長さなら見分けられる", async () => {
  await writeFile(join(root, "a.jsonl"), userLine("古い", "aaaaaaaa-1111-1111-1111-111111111111"));
  const old = snapshotTranscripts(root).get("a.jsonl")!;
  const next = Buffer.from(userLine("新しい", "bbbbbbbb-1111-1111-1111-111111111111"));
  const now = { dev: old.dev, ino: old.ino, size: next.length + 1000 };
  assert.ok(TRANSCRIPT_HEAD_BYTES > DEFAULT_HEAD_BYTES);
  assert.equal(wasReplaced({ ...old, head: old.head.subarray(0, DEFAULT_HEAD_BYTES) }, now, 10, next.subarray(0, TRANSCRIPT_HEAD_BYTES)), false); // 64 byte は同じ
  assert.equal(wasReplaced(old, now, 10, next.subarray(0, TRANSCRIPT_HEAD_BYTES)), true);
});

test("作り直し: 消えて、前より大きい file に替わっても、頭から読む（watch）", async () => {
  await writeFile(join(root, "a.jsonl"), otherLine(300, "aaaaaaaa-1111-1111-1111-111111111111"));
  const { w, seen } = watch("指示");
  await sleep(80);
  await unlink(join(root, "a.jsonl"));
  await writeFile(join(root, "a.jsonl"), userLine("指示", "bbbbbbbb-1111-1111-1111-111111111111") + otherLine(600));
  await until(() => seen.length === 1);
  w.stop();
});

test("作り直し: 消えずに中身が書き換わり、前より大きくても、頭から読む（watch）", async () => {
  await writeFile(join(root, "a.jsonl"), otherLine(300, "aaaaaaaa-1111-1111-1111-111111111111"));
  const { w, seen } = watch("指示");
  await sleep(80);
  await writeFile(join(root, "a.jsonl"), userLine("指示", "bbbbbbbb-1111-1111-1111-111111111111") + otherLine(600)); // 同じ inode のまま
  await until(() => seen.length === 1);
  w.stop();
});

test("作り直し: 起こす前に在った file が、消えて大きい file に替わった（promptWritten）", async () => {
  await writeFile(join(root, "a.jsonl"), otherLine(300, "aaaaaaaa-1111-1111-1111-111111111111"));
  const before = snapshotTranscripts(root);
  await unlink(join(root, "a.jsonl"));
  await writeFile(join(root, "a.jsonl"), userLine("指示", "bbbbbbbb-1111-1111-1111-111111111111") + otherLine(600));
  assert.equal(promptWritten(root, "指示", before), true);
});

test("作り直し: 消えずに書き換わった（promptWritten）", async () => {
  await writeFile(join(root, "a.jsonl"), otherLine(300, "aaaaaaaa-1111-1111-1111-111111111111"));
  const before = snapshotTranscripts(root);
  await writeFile(join(root, "a.jsonl"), userLine("指示", "bbbbbbbb-1111-1111-1111-111111111111") + otherLine(600));
  assert.equal(promptWritten(root, "指示", before), true);
});

test("追記だけ: 前に在った行は読み直さず、増えた分だけを 1 回だけ見る", async () => {
  await writeFile(join(root, "a.jsonl"), userLine("指示"));
  const before = snapshotTranscripts(root);
  assert.equal(promptWritten(root, "指示", before), false); // 控えた分より前の同じ文では反応しない
  const { w, seen } = watch("指示");
  await sleep(100);
  assert.equal(seen.length, 0);
  await appendFile(join(root, "a.jsonl"), otherLine(50));
  await sleep(100);
  assert.equal(seen.length, 0);
  assert.equal(promptWritten(root, "指示", before), false);
  await appendFile(join(root, "a.jsonl"), userLine("指示"));
  await until(() => seen.length === 1);
  await sleep(100);
  assert.equal(seen.length, 1);
  assert.equal(promptWritten(root, "指示", before), true);
  w.stop();
});
