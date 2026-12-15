import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claudeTranscriptOutputs, codexTurnsOutputs, createAttachmentMatcher } from "../src/conversation/history-import.js";
import { parseImageDims } from "../src/conversation/image-dims.js";
import { appendSent, readSent, SENT_LOG_MAX } from "../src/conversation/sent-log.js";

const line = (o: unknown) => JSON.stringify(o);
const T0 = Date.parse("2026-12-15T01:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
/** 寸法つきの PNG の header（中身は tag で変える） */
const png = (w: number, h: number, tag = "") => {
  const b = Buffer.alloc(33 + tag.length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b.write(tag, 33, "latin1");
  return b;
};
/** 向き付きの JPEG の header */
const jpeg = (w: number, h: number, orient: number) => {
  const tiff = Buffer.alloc(26);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orient, 18);
  const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(exif.length + 2) >> 8, (exif.length + 2) & 255]), exif]);
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]);
};
const imgB = (b: Buffer, mt = "image/png") => ({ type: "image", source: { type: "base64", media_type: mt, data: b.toString("base64") } });
const msgs = (outs: ReturnType<typeof claudeTranscriptOutputs>) => outs.flatMap((o) => (o.type === "event" && o.event.kind === "user_message" ? [o.event] : []));
const userLine = (content: unknown, ts: number, extra: Record<string, unknown> = {}) => line({ type: "user", timestamp: iso(ts), message: { role: "user", content }, ...extra });
const meta = (text: string, ts: number) => line({ type: "user", isMeta: true, timestamp: iso(ts), message: { role: "user", content: [{ type: "text", text }] } });
const asst = (id: string) => line({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text: "ok" }] } });

const withDir = async (f: (dir: string, root: string) => Promise<void>) => {
  const root = mkdtempSync(join(process.cwd(), ".m1-"));
  try {
    const dir = join(root, "attachments");
    mkdirSync(dir);
    await f(dir, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const save = (dir: string, name: string, b: Buffer, mtimeMs: number) => {
  writeFileSync(join(dir, name), b);
  utimesSync(join(dir, name), mtimeMs / 1000, mtimeMs / 1000);
};
const ids = (u: { attachments?: { id: string }[] } | undefined) => (u?.attachments ?? []).map((a) => a.id);
const centerRef = { kind: "center" };

test("1 記録: 縮んだ画像（sha256 不一致）でも記録の file が付く。記録が無い・壊れていると今の印のまま", async () => {
  await withDir(async (dir, root) => {
    save(dir, "a.png", png(4032, 3024, "orig"), T0 - 5000);
    const m = await createAttachmentMatcher(dir);
    const t = [userLine([{ type: "text", text: "見て" }, imgB(png(2576, 1932, "small"))], T0, { uuid: "u1" })].join("\n");
    const log = join(root, "sent-messages.jsonl");
    appendSent(log, { at: T0, text: "見て", files: ["a.png"], from: { kind: "web", id: "c1" }, uuid: "u1" });
    assert.equal(statSync(log).mode & 0o777, 0o600);
    const [u] = msgs(claudeTranscriptOutputs(t, "s", () => 1, m, readSent(log)));
    assert.deepEqual(ids(u), ["a.png"]);
    assert.equal(u!.from.kind, "web");
    // 記録が無い
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(t, "s", () => 1, m, readSent(join(root, "none"))))[0]), ["history-image-1"]);
    // 壊れている（読めない行だけ・途中の壊れた行は飛ばす）
    writeFileSync(log, "{not json\n[1]\n" + JSON.stringify({ at: "x" }) + "\n" + JSON.stringify({ at: T0, text: "見て", files: ["a.png"], from: { kind: "web" }, uuid: "u1" }) + "\n{trunc");
    assert.equal(readSent(log).length, 1);
    writeFileSync(log, "\u0000\u0001garbage");
    assert.deepEqual(readSent(log), []);
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(t, "s", () => 1, m, readSent(log)))[0]), ["history-image-1"]);
  });
});

test("1 記録: 上限（新しい方から）・同じ文の 2 回目は時刻の近い方・uuid が優先", async () => {
  await withDir(async (_dir, root) => {
    const log = join(root, "sent-messages.jsonl");
    for (let i = 0; i < SENT_LOG_MAX + 5; i++) appendSent(log, { at: i, text: `m${i}`, files: [], from: centerRef });
    const r = readSent(log);
    assert.equal(r.length, SENT_LOG_MAX);
    assert.equal(r[r.length - 1]!.text, `m${SENT_LOG_MAX + 4}`);
    const t = [userLine("同じ", T0 + 60_000, { uuid: "u2" }), userLine("同じ", T0 + 120_000, { uuid: "u3" })].join("\n");
    const sent = [
      { at: T0 + 60_000, text: "同じ", files: [], from: { kind: "a" }, uuid: "u2" },
      { at: T0 + 120_000, text: "同じ", files: [], from: { kind: "b" }, uuid: "u3" },
    ];
    // uuid で 1 つずつ
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, undefined, sent)).map((u) => u.from.kind), ["a", "b"]);
  });
});

test("1 動作中に送った発言（queued_command）にも記録の画像と送り手が付く", async () => {
  await withDir(async (dir) => {
    save(dir, "q.png", png(3000, 2000, "o"), T0 - 1000);
    const m = await createAttachmentMatcher(dir);
    const t = [
      userLine("最初", T0 - 60_000),
      asst("m1"),
      line({ type: "attachment", uuid: "x", timestamp: iso(T0), attachment: { type: "queued_command", prompt: [{ type: "text", text: "途中" }, imgB(png(2576, 1717, "s"))], commandMode: "prompt", source_uuid: "qq" } }),
      asst("m2"),
    ].join("\n");
    const sent = [{ at: T0, text: "途中", files: ["q.png"], from: { kind: "web" }, uuid: "qq" }];
    const us = msgs(claudeTranscriptOutputs(t, "s", () => 1, m, sent));
    assert.deepEqual(ids(us[1]), ["q.png"]);
    assert.equal(us[1]!.from.kind, "web");
  });
});

test("2 縮んだ画像（meta の original 寸法）: 寸法と時刻で保存した file に付く。記録は無し", async () => {
  await withDir(async (dir) => {
    save(dir, "p1.png", png(4032, 3024, "p1"), T0 - 3000);
    save(dir, "other.png", png(500, 500, "o"), T0 - 2000);
    const m = await createAttachmentMatcher(dir);
    const t = [userLine([{ type: "text", text: "写真" }, imgB(png(2576, 1932, "shrunk"))], T0), meta("[Image: original 4032x3024, displayed at 2576x1932. Multiply coordinates by 1.57 to map to original image.]", T0), asst("m1")].join("\n");
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(t, "s", () => 1, m))[0]), ["p1.png"]);
    // meta が無ければ印のまま（寸法の手掛かりが無い）
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(userLine([imgB(png(2576, 1932, "shrunk"))], T0), "s", () => 1, m))[0]), ["history-image-1"]);
  });
});

test("2 同じ寸法の写真が 2 枚: 時刻と順で決まる時は付け、決まらない時は印のまま", async () => {
  await withDir(async (dir) => {
    save(dir, "a.png", png(4032, 3024, "a"), T0 - 90_000);
    save(dir, "b.png", png(4032, 3024, "b"), T0 + 30_000);
    const m = await createAttachmentMatcher(dir);
    const dim = "[Image: original 4032x3024, displayed at 2576x1932.]";
    const small = () => imgB(png(2576, 1932, String(Math.random())));
    const t = [userLine([small()], T0), meta(dim, T0), asst("m1"), userLine([small()], T0 + 60_000), meta(dim, T0 + 60_000), asst("m2")].join("\n");
    // 1 つ目は T0 以前の a だけ、2 つ目は 1 つ目より後の b だけ → 決まる
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, m)).map(ids), [["a.png"], ["b.png"]]);
    // 決まらない: 同じ窓に 2 枚（どちらが 1 枚目か分からない）
    save(dir, "c.png", png(4032, 3024, "c"), T0 - 80_000);
    const m2 = await createAttachmentMatcher(dir);
    const one = [userLine([small()], T0), meta(dim, T0), asst("m1")].join("\n");
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(one, "s", () => 1, m2))[0]), ["history-image-1"]);
    // 1 発言に同じ寸法 2 枚（順が逆でも分からない）→ 印のまま
    const two = [userLine([small(), small()], T0), meta(dim, T0), meta(dim, T0), asst("m1")].join("\n");
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(two, "s", () => 1, m2))[0]), ["history-image-1", "history-image-2"]);
  });
});

test("2 JPEG の向き: 縦横が入れ替わる向き（6）の file と original の寸法が合う", async () => {
  const j = jpeg(4032, 3024, 6);
  assert.deepEqual(parseImageDims(j), { width: 4032, height: 3024, displayWidth: 3024, displayHeight: 4032 });
  assert.deepEqual(parseImageDims(jpeg(10, 20, 1)), { width: 10, height: 20, displayWidth: 10, displayHeight: 20 });
  assert.deepEqual(parseImageDims(png(7, 9)), { width: 7, height: 9, displayWidth: 7, displayHeight: 9 });
  await withDir(async (dir) => {
    save(dir, "r.jpg", j, T0 - 1000);
    const m = await createAttachmentMatcher(dir);
    const t = [userLine([imgB(png(1932, 2576, "s"))], T0), meta("[Image: original 3024x4032, displayed at 1932x2576.]", T0), asst("m")].join("\n");
    assert.deepEqual(ids(msgs(claudeTranscriptOutputs(t, "s", () => 1, m))[0]), ["r.jpg"]);
  });
});

test("3 codex: 記録が在れば file と送り手を使う（無ければ今まで通り）", async () => {
  await withDir(async (dir) => {
    save(dir, "c1.png", png(3000, 3000, "c"), T0);
    const m = await createAttachmentMatcher(dir);
    const turns = [{ status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "x" }, { type: "image", url: `data:image/png;base64,${png(10, 10, "zz").toString("base64")}` }] }] }];
    assert.deepEqual(ids(msgs(codexTurnsOutputs(turns, "s", () => 1, m))[0]), ["history-image-1"]);
    const u = msgs(codexTurnsOutputs(turns, "s", () => 1, m, [{ at: T0, text: "x", files: ["c1.png"], from: { kind: "web" }, thread: "s" }]))[0]!;
    assert.deepEqual(ids(u), ["c1.png"]);
    assert.equal(u.from.kind, "web");
  });
});

test("4 送り手: 記録に center の発言（再起動の知らせ）が在れば、2 回目の起こし直しでも center", async () => {
  const text = "[bantou] app が再起動した";
  const t = userLine(text, T0, { uuid: "r1" });
  assert.equal(msgs(claudeTranscriptOutputs(t, "s", () => 1))[0]!.from.kind, "user");
  assert.equal(msgs(claudeTranscriptOutputs(t, "s", () => 1, undefined, [{ at: T0, text, files: [], from: centerRef, uuid: "r1" }]))[0]!.from.kind, "center");
});

test("3 起動: 添付 1,000 個で、合わない画像が在っても寸法は時刻の窓だけ読む（時間を測る）", async () => {
  await withDir(async (dir) => {
    for (let i = 0; i < 1000; i++) save(dir, `f${String(i).padStart(4, "0")}.png`, png(100 + i, 100, `t${i}`), T0 - 1_000_000 + i * 1000);
    save(dir, "big.png", png(4032, 3024, "big"), T0 - 500);
    const t0 = performance.now();
    const m = await createAttachmentMatcher(dir);
    const t1 = performance.now();
    const t = [userLine([imgB(png(2576, 1932, "s"))], T0), meta("[Image: original 4032x3024, displayed at 2576x1932.]", T0)].join("\n");
    const u = msgs(claudeTranscriptOutputs(t, "s", () => 1, m))[0];
    const t2 = performance.now();
    assert.deepEqual(ids(u), ["big.png"]);
    console.log(`m1 timing: list ${(t1 - t0).toFixed(1)}ms, resolve ${(t2 - t1).toFixed(1)}ms`);
    assert.ok(existsSync(join(dir, "big.png")));
  });
});
