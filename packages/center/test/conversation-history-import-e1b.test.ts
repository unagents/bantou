import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { claudeTranscriptOutputs, claudeTranscriptOutputsAsync, codexTurnsOutputs, findClaudeTranscript, importHistoryIfEmpty, readTranscriptTail, readTranscriptTailAsync } from "../src/conversation/history-import.js";

const mk = (log: { maxEvents?: number } = {}) => {
  const budget = createBufferBudget({ epoch: "ep", log: { maxEvents: 20_000, maxBytes: 64 * 1024 * 1024, ...log } });
  return createConversationHub({ budget, now: () => 1 });
};
const line = (o: unknown) => JSON.stringify(o);
const jsonl = [
  line({ type: "file-history-snapshot", snapshot: {} }),
  line({ type: "user", message: { role: "user", content: "こんにちは" } }),
  line({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "やあ" }, { type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } }] } }),
  "{ これは壊れた行",
  line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "a.txt" }] } }),
  line({ type: "assistant", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "終わり" }] } }),
].join("\n");

test("claude の jsonl から user・assistant・道具の event が並び、壊れた行・知らない行は飛ばす", () => {
  const hub = mk();
  const n = importHistoryIfEmpty(hub, "s", claudeTranscriptOutputs(jsonl, "sid"));
  const kinds = hub.page("s", { latest: true }, 40).events.map((e) => e.kind);
  assert.equal(n, 5);
  assert.deepEqual(kinds, ["user_message", "assistant_block", "tool_call", "tool_result", "assistant_block"]);
  assert.ok(!JSON.stringify(hub.page("s", { latest: true }, 40).events).includes("壊れた"));
});

test("hub に既に在れば二重に入れない", () => {
  const hub = mk();
  assert.equal(importHistoryIfEmpty(hub, "s", claudeTranscriptOutputs(jsonl, "sid")), 5);
  assert.equal(importHistoryIfEmpty(hub, "s", claudeTranscriptOutputs(jsonl, "sid")), 0);
  assert.equal(hub.page("s", { latest: true }, 40).events.length, 5);
});

test("上限で古い側が切れ、新しい側が残り、印（droppedBefore）が付く", () => {
  const hub = mk({ maxEvents: 3 });
  importHistoryIfEmpty(hub, "s", claudeTranscriptOutputs(jsonl, "sid"));
  const p = hub.page("s", { latest: true }, 40);
  assert.equal(p.events.length, 3);
  assert.equal(p.events.at(-1)?.kind, "assistant_block");
  assert.ok(p.events[0].seq > 1);
});

test("jsonl の場所を CLAUDE_CONFIG_DIR / HOME の下から見つけ、読むだけ（file は変わらない）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e1b-"));
  const proj = join(dir, "projects", "-work-x");
  mkdirSync(proj, { recursive: true });
  const f = join(proj, "abc.jsonl");
  writeFileSync(f, jsonl);
  assert.equal(await findClaudeTranscript(dir, "/work/x", "abc"), f);
  assert.equal(await findClaudeTranscript(dir, "/elsewhere", "abc"), f, "E1g: id が在れば cwd の dir に無くても projects の下を id で探す");
  assert.equal(await findClaudeTranscript(dir, "/work/x", "zzz"), undefined);
  assert.equal(readTranscriptTail(f), jsonl);
  assert.equal(readFileSync(f, "utf8"), jsonl);
  assert.equal(readTranscriptTail(f, 40)?.split("\n").every((l) => l === "" || l.startsWith("{")), true);
});

test("codex の turns から user・assistant・道具・turn_end が並ぶ", () => {
  const hub = mk();
  const turns = [
    {
      status: "completed",
      items: [
        { type: "userMessage", id: "u1", content: [{ type: "text", text: "やって" }] },
        { type: "commandExecution", id: "c1", command: "ls", cwd: "/", status: "completed", exitCode: 0, aggregatedOutput: "x" },
        { type: "agentMessage", id: "a1", text: "済んだ" },
      ],
    },
  ];
  importHistoryIfEmpty(hub, "s", codexTurnsOutputs(turns, "th"));
  assert.deepEqual(
    hub.page("s", { latest: true }, 40).events.map((e) => e.kind),
    ["user_message", "tool_call", "tool_result", "assistant_block", "turn_end"],
  );
  assert.deepEqual(codexTurnsOutputs(undefined, "th"), []);
});

test("E1f LOW-1: isSidechain の行（assistant・user・tool_result）は取り込まない", () => {
  const side = [
    jsonl,
    line({ type: "assistant", isSidechain: true, message: { id: "s1", role: "assistant", content: [{ type: "text", text: "SIDE-A" }, { type: "tool_use", id: "tus", name: "Bash", input: {} }] } }),
    line({ type: "user", isSidechain: true, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tus", content: "SIDE-R" }] } }),
    line({ type: "user", isSidechain: true, message: { role: "user", content: "SIDE-U" } }),
  ].join("\n");
  const hub = mk();
  importHistoryIfEmpty(hub, "s", claudeTranscriptOutputs(side, "sid"));
  const all = JSON.stringify(hub.page("s", { latest: true }, 40).events);
  assert.ok(!/SIDE-/.test(all));
  assert.equal(hub.page("s", { latest: true }, 40).events.length, 5);
});

test("E1f MED-3: 非同期の読み・解釈は同期版と同じ結果（上限で先頭の欠けた行を捨てる）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e1f-"));
  const f = join(dir, "t.jsonl");
  const big = Array.from({ length: 1000 }, (_, i) => line({ type: "user", message: { role: "user", content: `m${i}` } })).join("\n");
  writeFileSync(f, big);
  assert.equal(await readTranscriptTailAsync(f), readTranscriptTail(f));
  assert.equal(await readTranscriptTailAsync(f, 5000), readTranscriptTail(f, 5000));
  assert.equal(await readTranscriptTailAsync(join(dir, "none")), undefined);
  const a = await claudeTranscriptOutputsAsync(big, "sid", () => 1);
  assert.deepEqual(a, claudeTranscriptOutputs(big, "sid", () => 1));
  assert.equal(a.length, 1000);
});

test("transcript の origin.kind が human の発言は利用者の発言（from.kind user）。peer・synthetic は peer のまま", () => {
  const text = [
    line({ type: "user", origin: { kind: "human" }, message: { role: "user", content: "端末で打った" } }),
    line({ type: "user", origin: { kind: "peer", from: "x" }, message: { role: "user", content: "他から" } }),
    line({ type: "user", isSynthetic: true, origin: { kind: "human" }, message: { role: "user", content: "合成" } }),
  ].join("\n");
  const hub = mk();
  importHistoryIfEmpty(hub, "s", claudeTranscriptOutputs(text, "sid"));
  const evs = hub.page("s", { latest: true }, 40).events as Array<{ kind: string; text: string; from: { kind: string } }>;
  assert.deepEqual(evs.map((e) => [e.text, e.from.kind]), [["端末で打った", "user"], ["他から", "peer"], ["合成", "peer"]]);
});

test("画像だけの発言も履歴に出る（text は空のまま・添付の印つき。claude・codex）", () => {
  const img = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };
  const c = claudeTranscriptOutputs(line({ type: "user", message: { role: "user", content: [img] } }), "sid");
  const ev = c.flatMap((o) => (o.type === "event" && o.event.kind === "user_message" ? [o.event] : []));
  assert.equal(ev.length, 1);
  assert.equal(ev[0]!.text, "");
  assert.equal(ev[0]!.attachments?.length, 1);
  const x = codexTurnsOutputs([{ status: "completed", items: [{ type: "userMessage", content: [{ type: "image", url: "data:image/png;base64,AA==" }] }] }], "th");
  const xe = x.flatMap((o) => (o.type === "event" && o.event.kind === "user_message" ? [o.event] : []));
  assert.equal(xe.length, 1);
  assert.equal(xe[0]!.attachments?.length, 1);
});
