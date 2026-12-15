import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeTranscriptOutputs } from "../src/conversation/history-import.js";
import { createNormalizer } from "../src/conversation/normalize.js";
import type { SentEntry } from "../src/conversation/sent-log.js";

const SID = "sess-1";
const T0 = Date.parse("2026-12-15T01:00:00Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const line = (o: unknown) => JSON.stringify(o);
const user = (uuid: string, text: string, s: number) => line({ type: "user", uuid, timestamp: iso(s), message: { role: "user", content: text } });
const asst = (uuid: string, text: string, s: number, model = "claude-x") => line({ type: "assistant", uuid, timestamp: iso(s), message: { id: `m-${uuid}`, role: "assistant", model, content: [{ type: "text", text }] } });
const sent = (uuid: string | undefined, text: string, s: number, over: Partial<SentEntry> = {}): SentEntry => ({ at: T0 + s * 1000, text, files: [], from: { kind: "web" }, ...(uuid ? { uuid } : {}), sid: SID, ...over });
const run = (lines: string[], entries: SentEntry[]) =>
  claudeTranscriptOutputs(lines.join("\n"), SID, Date.now, undefined, entries).flatMap((o) => (o.type === "event" && o.event.kind === "user_message" ? [o.event] : []));
const base = [user("u1", "hello", 0), asst("a1", "hi", 1)];

test("O1-1 待ち 1 つ: 届かなかった発言が印つきで出る（末尾）", () => {
  const m = run(base, [sent("u1", "hello", 0), sent("w1", "waiting", 5)]);
  assert.deepEqual(m.map((x) => [x.text, x.undelivered === true]), [["hello", false], ["waiting", true]]);
});

test("O1-2 待ち 2 つ + 写真付き + 画像だけ: 全部出る。順は時刻", () => {
  const m = run(base, [sent("w1", "one", 5), sent("w2", "two", 6, { files: ["a.png"] }), sent("w3", "", 7, { files: ["b.png", "c.png"] })]);
  const u = m.filter((x) => x.undelivered);
  assert.deepEqual(u.map((x) => x.text), ["one", "two", ""]);
  assert.deepEqual(u.map((x) => (x.attachments ?? []).map((a) => a.id)), [[], ["a.png"], ["b.png", "c.png"]]);
});

test("O1-3 時刻の位置: 後の行の前に入る", () => {
  const m = run([user("u1", "hello", 0), asst("a1", "hi", 10)], [sent("w1", "mid", 5)]);
  assert.deepEqual(m.map((x) => x.text), ["hello", "mid"]);
  const all = claudeTranscriptOutputs([user("u1", "hello", 0), asst("a1", "hi", 10)].join("\n"), SID, Date.now, undefined, [sent("w1", "mid", 5)]);
  assert.equal(all[all.length - 1]!.type === "event" && all[all.length - 1]!.event.kind, "assistant_block");
});

test("O1-4 リセッションの前後: 別の session id・id の無い古い行は出さない", () => {
  const m = run(base, [sent("w1", "old", 5, { sid: "other" }), sent("w2", "legacy", 5, { sid: undefined }), sent("w3", "mine", 6)]);
  assert.deepEqual(m.filter((x) => x.undelivered).map((x) => x.text), ["mine"]);
});

test("O1-5 後から transcript に現れたら印は出ない", () => {
  const m = run([...base, user("w1", "waiting", 5)], [sent("w1", "waiting", 5)]);
  assert.deepEqual(m.map((x) => x.undelivered === true), [false, false]);
  const q = run([...base, line({ type: "attachment", uuid: "q1", timestamp: iso(5), attachment: { type: "queued_command", prompt: "waiting", source_uuid: "w1" } })], [sent("w1", "waiting", 5)]);
  assert.equal(q.filter((x) => x.undelivered).length, 0);
});

test("O1-6 center・peer の発言と uuid の無い記録は対象外", () => {
  const m = run(base, [sent("c1", "notice", 5, { from: { kind: "center" } }), sent("p1", "peer", 6, { from: { kind: "peer" } }), sent(undefined, "no-uuid", 7)]);
  assert.equal(m.filter((x) => x.undelivered).length, 0);
});

test("O1-7 transcript の頭より前の記録（tail で切れた分）は出さない", () => {
  const m = run(base, [sent("w0", "before", -3600)]);
  assert.equal(m.filter((x) => x.undelivered).length, 0);
});

test("O1-8 [Image: original …] の meta の文は会話に出ない（peer 扱いでも）", () => {
  const meta = "[Image: original 3000x2000, displayed at 2000x1333. Multiply coordinates by 1.50 to map to original image.]";
  const m = run([...base, line({ type: "user", uuid: "m1", timestamp: iso(2), origin: { kind: "peer", from: "x" }, message: { role: "user", content: meta } })], []);
  assert.deepEqual(m.map((x) => x.text), ["hello"]);
  const n = createNormalizer({ now: Date.now, sessionId: SID });
  const outs = n.push({ kind: "user", line: { type: "user", origin: { kind: "peer" }, message: { role: "user", content: meta } } } as never);
  assert.equal(outs.filter((o) => o.type === "event" && o.event.kind === "user_message").length, 0);
});

test("O1-9 No response requested.（synthetic）は出ない。他の synthetic・普通の行は出る", () => {
  const blocks = (lines: string[]) => claudeTranscriptOutputs(lines.join("\n"), SID).flatMap((o) => (o.type === "event" && o.event.kind === "assistant_block" ? [o.event.text] : []));
  assert.deepEqual(blocks([user("u1", "x", 0), asst("a1", "No response requested.", 1, "<synthetic>")]), []);
  assert.deepEqual(blocks([user("u1", "x", 0), asst("a1", "API Error: 500", 1, "<synthetic>")]), ["API Error: 500"]);
  assert.deepEqual(blocks([user("u1", "x", 0), asst("a1", "No response requested.", 1)]), ["No response requested."]);
});
