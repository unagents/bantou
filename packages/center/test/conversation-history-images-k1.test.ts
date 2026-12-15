import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claudeTranscriptOutputs, codexTurnsOutputs, createAttachmentMatcher } from "../src/conversation/history-import.js";
import { createNormalizer } from "../src/conversation/normalize.js";

const line = (o: unknown) => JSON.stringify(o);
const PNG_A = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("aaaa-image-a")]);
const PNG_B = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("bbbb-image-b")]); // A と同じ大きさ・違う中身
const img = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: b.toString("base64") } });
const msgs = (outs: ReturnType<typeof claudeTranscriptOutputs>) =>
  outs.flatMap((o) => (o.type === "event" && o.event.kind === "user_message" ? [o.event] : []));

const withDir = async (f: (dir: string) => Promise<void>) => {
  const root = mkdtempSync(join(process.cwd(), ".k1-"));
  try {
    const dir = join(root, "attachments");
    mkdirSync(dir);
    writeFileSync(join(dir, "20261215-010101-01.png"), PNG_A);
    writeFileSync(join(dir, "20261215-010101-02.png"), PNG_B);
    await f(dir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("1 写真: 大きさが同じでも sha256 で正しい file に付く。一致しなければ今の印", async () => {
  await withDir(async (dir) => {
    const m = await createAttachmentMatcher(dir);
    const t = [
      line({ type: "user", uuid: "u1", message: { role: "user", content: [{ type: "text", text: "見て" }, img(PNG_B), img(PNG_A), img(Buffer.from("zzz"))] } }),
    ].join("\n");
    const [u] = msgs(claudeTranscriptOutputs(t, "sid", () => 1, m));
    assert.deepEqual(u!.attachments!.map((a) => a.id), ["20261215-010101-02.png", "20261215-010101-01.png", "history-image-3"]);
    assert.equal(u!.attachments![0]!.mimeType, "image/png");
    // matcher 無し・dir 無しは今まで通り
    assert.equal(msgs(claudeTranscriptOutputs(t, "sid"))[0]!.attachments![0]!.id, "history-image-1");
    const none = await createAttachmentMatcher(join(dir, "nothing"));
    assert.equal(msgs(claudeTranscriptOutputs(t, "sid", () => 1, none))[0]!.attachments![0]!.id, "history-image-1");
  });
});

test("1 codex: localImage の path と data: url から同じ形で付ける", async () => {
  await withDir(async (dir) => {
    const m = await createAttachmentMatcher(dir);
    const turns = [{ status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "x" }, { type: "localImage", path: join(dir, "20261215-010101-02.png") }, { type: "image", url: `data:image/png;base64,${PNG_A.toString("base64")}` }, { type: "localImage", path: "/elsewhere/a.png" }] }] }];
    const [u] = msgs(codexTurnsOutputs(turns, "sid", () => 1, m));
    assert.deepEqual(u!.attachments!.map((a) => a.id), ["20261215-010101-02.png", "20261215-010101-01.png", "history-image-3"]);
  });
});

const queued = (prompt: unknown, extra: Record<string, unknown> = {}, uuid = "q1") => line({ type: "attachment", uuid, attachment: { type: "queued_command", prompt, commandMode: "prompt", ...extra } });
const asst = (id: string, text: string) => line({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }] } });
const user = (text: string, uuid?: string) => line({ type: "user", ...(uuid ? { uuid } : {}), message: { role: "user", content: text } });

test("2 動作中に送った発言: 正しい位置に出る。画像も付く", async () => {
  await withDir(async (dir) => {
    const m = await createAttachmentMatcher(dir);
    const t = [user("最初"), asst("m1", "作業中"), queued([{ type: "text", text: "途中の発言" }, img(PNG_A)]), asst("m2", "答え")].join("\n");
    const outs = claudeTranscriptOutputs(t, "sid", () => 1, m);
    const kinds = outs.map((o) => (o.type === "event" ? (o.event.kind === "user_message" ? `u:${o.event.text}` : o.event.kind) : ""));
    assert.deepEqual(kinds, ["u:最初", "assistant_block", "u:途中の発言", "assistant_block"]);
    assert.equal(msgs(outs)[1]!.attachments![0]!.id, "20261215-010101-01.png");
    assert.equal(msgs(outs)[1]!.from.kind, "user");
  });
});

test("2 同じ発言が直後の user の行にも在れば二重に出さない（uuid か中身）。後の同じ文は出す", () => {
  const t = [asst("m1", "a"), queued("途中", {}, "q1"), user("途中", "q1"), asst("m2", "b"), queued("もう一度", {}), user("もう一度"), user("途中")].join("\n");
  const texts = msgs(claudeTranscriptOutputs(t, "sid")).map((e) => e.text);
  assert.deepEqual(texts, ["途中", "もう一度", "途中"]);
});

test("2 利用者の発言でない物は出さない。peer は peer", () => {
  const t = [
    queued("<system-reminder>x</system-reminder>"),
    queued("<task-notification>done</task-notification>", { origin: { kind: "task-notification" } }),
    queued("裏の task", { origin: { kind: "task-notification" } }),
    queued("meta", { isMeta: true }),
    queued("hook", { origin: { kind: "plugin", name: "p" } }),
    queued("slash", { commandMode: "bash" }),
    queued("端末の発言", { origin: { kind: "human" } }),
    queued("messenger の知らせ", { origin: { kind: "peer", from: "other" } }),
  ].join("\n");
  const r = msgs(claudeTranscriptOutputs(t, "sid"));
  assert.deepEqual(r.map((e) => [e.text, e.from.kind]), [["端末の発言", "user"], ["messenger の知らせ", "peer"]]);
});

test("3 tool_progress は会話に出さない。知らない type は unknown_line のまま", () => {
  const n = createNormalizer({ now: () => 1, sessionId: "s" });
  for (const type of ["tool_progress", "keep_alive", "ping", "stream_request_start", "compact_progress", "sdk_status", "session_state_changed", "prompt_suggestion", "command_lifecycle", "rate_limit_event"]) {
    assert.deepEqual(n.pushText(JSON.stringify({ type, tool_use_id: "t", elapsed_time_seconds: 25 })), [], type);
  }
  const out = n.pushText(JSON.stringify({ type: "brand_new" }));
  assert.equal(out.length, 1);
  assert.ok(out[0]!.type === "event" && out[0]!.event.kind === "notice" && out[0]!.event.code === "unknown_line");
});
