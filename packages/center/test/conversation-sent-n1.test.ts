import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claudeTranscriptOutputs, codexTurnsOutputs, createAttachmentMatcher } from "../src/conversation/history-import.js";
import { parseImageDims } from "../src/conversation/image-dims.js";
import { appendSent, readSent, type SentEntry } from "../src/conversation/sent-log.js";

const line = (o: unknown) => JSON.stringify(o);
const T0 = Date.parse("2026-12-15T01:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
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
const seg = (m: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
const exif = (orient: number) => {
  const tiff = Buffer.alloc(26);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orient, 18);
  return seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]));
};
const jpegWith = (w: number, h: number, segs: Buffer[]) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), ...segs, Buffer.from([0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.from([0xff, 0xd9])]);
const imgB = (b: Buffer, mt = "image/png") => ({ type: "image", source: { type: "base64", media_type: mt, data: b.toString("base64") } });
const msgs = (outs: ReturnType<typeof claudeTranscriptOutputs>) => outs.flatMap((o) => (o.type === "event" && o.event.kind === "user_message" ? [o.event] : []));
const userLine = (content: unknown, ts: number, extra: Record<string, unknown> = {}) => line({ type: "user", timestamp: iso(ts), message: { role: "user", content }, ...extra });
const meta = (w: number, h: number, ts: number) => line({ type: "user", isMeta: true, timestamp: iso(ts), message: { role: "user", content: [{ type: "text", text: `[Image: original ${w}x${h}, displayed at 100x100.]` }] } });
const asst = (id: string) => line({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text: "ok" }] } });
const ids = (u: { attachments?: { id: string }[] } | undefined) => (u?.attachments ?? []).map((a) => a.id);
const withDir = async (f: (dir: string, root: string) => Promise<void>) => {
  const root = mkdtempSync(join(process.cwd(), ".n1-"));
  try {
    const dir = join(root, "attachments");
    mkdirSync(dir);
    await f(dir, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const save = (dir: string, name: string, b: Buffer, ms: number) => {
  writeFileSync(join(dir, name), b);
  utimesSync(join(dir, name), ms / 1000, ms / 1000);
};
const web = { kind: "web" };

test("a 記録の途中の 1 行が欠けても、後の発言に違う写真を付けない（uuid の一致だけ）", async () => {
  await withDir(async (dir) => {
    save(dir, "a.png", png(4000, 3000, "a"), T0 - 1000);
    save(dir, "b.png", png(4000, 3001, "b"), T0 + 59_000);
    save(dir, "c.png", png(4000, 3002, "c"), T0 + 119_000);
    const m = await createAttachmentMatcher(dir);
    const small = (t: string) => imgB(png(100, 100, t));
    const t = [userLine([small("1")], T0, { uuid: "u1" }), userLine([small("2")], T0 + 60_000, { uuid: "u2" }), userLine([small("3")], T0 + 120_000, { uuid: "u3" })].join("\n");
    const sent: SentEntry[] = [
      { at: T0, text: "", files: ["a.png"], from: web, uuid: "u1" },
      { at: T0 + 120_000, text: "", files: ["c.png"], from: web, uuid: "u3" },
    ];
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, m, sent)).map(ids), [["a.png"], ["history-image-1"], ["c.png"]]);
  });
});

test("b 記録の無い前の版の発言の近くで、同じ枚数の画像だけの発言を送っても取り違えない・uuid なしの記録は使わない", async () => {
  await withDir(async (dir) => {
    save(dir, "new.png", png(3000, 2000, "n"), T0 + 100_000);
    const m = await createAttachmentMatcher(dir);
    const t = [userLine([imgB(png(100, 100, "old"))], T0 + 60_000, { uuid: "old" }), userLine([imgB(png(100, 100, "new"))], T0 + 100_000, { uuid: "u2" })].join("\n");
    const sent: SentEntry[] = [{ at: T0 + 100_000, text: "", files: ["new.png"], from: web, uuid: "u2" }];
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, m, sent)).map(ids), [["history-image-1"], ["new.png"]]);
    // uuid の無い記録（公開前の形）は使わない
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, m, [{ at: T0 + 100_000, text: "", files: ["new.png"], from: web }])).map(ids), [["history-image-1"], ["history-image-1"]]);
  });
});

test("uuid の一致: user の行・queued_command の source_uuid。枚数が違えば使わない。同じ文を 3 回", async () => {
  await withDir(async (dir) => {
    for (const n of ["a", "b", "c"]) save(dir, `${n}.png`, png(3000, 2000, n), T0);
    const m = await createAttachmentMatcher(dir);
    const q = (u: string) => line({ type: "attachment", timestamp: iso(T0 + 1000), attachment: { type: "queued_command", prompt: [{ type: "text", text: "同じ" }, imgB(png(9, 9, u))], commandMode: "prompt", source_uuid: u } });
    const t = [userLine([{ type: "text", text: "同じ" }, imgB(png(9, 9, "1"))], T0, { uuid: "u1" }), q("u2"), asst("m"), userLine([{ type: "text", text: "同じ" }, imgB(png(9, 9, "3"))], T0 + 2000, { uuid: "u3" })].join("\n");
    const sent: SentEntry[] = [
      { at: 0, text: "同じ", files: ["c.png"], from: web, uuid: "u3" },
      { at: 0, text: "同じ", files: ["a.png"], from: web, uuid: "u1" },
      { at: 0, text: "同じ", files: ["b.png", "a.png"], from: web, uuid: "u2" }, // 枚数が違う
    ];
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, m, sent)).map(ids), [["a.png"], ["history-image-1"], ["c.png"]]);
  });
});

test("c codex: リセッションの前の会話の記録（別の thread）は使わない。同じ thread で順・文・枚数が合う時だけ使う", async () => {
  await withDir(async (dir) => {
    save(dir, "x.png", png(10, 10, "x"), T0);
    const m = await createAttachmentMatcher(dir);
    const um = (text: string) => ({ type: "userMessage", content: [{ type: "text", text }, { type: "image", url: `data:image/png;base64,${png(5, 5, text).toString("base64")}` }] });
    const turns = [{ status: "completed", items: [um("p")] }, { status: "completed", items: [um("q")] }];
    const old: SentEntry[] = [{ at: 0, text: "p", files: ["x.png"], from: web, thread: "old-thread" }];
    assert.deepEqual(msgs(codexTurnsOutputs(turns, "new-thread", () => 1, m, old)).map(ids), [["history-image-1"], ["history-image-1"]]);
    const own: SentEntry[] = [{ at: 0, text: "q", files: ["x.png"], from: web, thread: "t" }];
    assert.deepEqual(msgs(codexTurnsOutputs(turns, "t", () => 1, m, own)).map(ids), [["history-image-1"], ["x.png"]]);
    // 文が合わない → 使わない
    assert.deepEqual(msgs(codexTurnsOutputs(turns, "t", () => 1, m, [{ ...own[0]!, text: "zzz" }])).map(ids), [["history-image-1"], ["history-image-1"]]);
    // thread の無い記録は使わない
    assert.deepEqual(msgs(codexTurnsOutputs(turns, "t", () => 1, m, [{ at: 0, text: "q", files: ["x.png"], from: web }])).map(ids), [["history-image-1"], ["history-image-1"]]);
  });
});

test("寸法の道: 同じ寸法の 2 枚（順が逆）・付けて外した写真・先の発言に取られる並びは印のまま。決まる時は付く", async () => {
  await withDir(async (dir) => {
    const D = (n: number) => `[${n}]`;
    void D;
    save(dir, "a.png", png(4032, 3024, "a"), T0 - 5000);
    const m1 = await createAttachmentMatcher(dir);
    const one = [userLine([imgB(png(100, 100, "s"))], T0), meta(4032, 3024, T0), asst("x")].join("\n");
    assert.deepEqual(msgs(claudeTranscriptOutputs(one, "s", () => 1, m1)).map(ids), [["a.png"]]);
    // 付けて外した同じ寸法の写真（送ってない）が在る → 2 つ → 印
    save(dir, "dropped.png", png(4032, 3024, "d"), T0 - 20_000);
    const m2 = await createAttachmentMatcher(dir);
    assert.deepEqual(msgs(claudeTranscriptOutputs(one, "s", () => 1, m2)).map(ids), [["history-image-1"]]);
    // 1 発言に同じ寸法 2 枚 → 印
    const two = [userLine([imgB(png(100, 100, "s1")), imgB(png(100, 100, "s2"))], T0), meta(4032, 3024, T0), meta(4032, 3024, T0), asst("x")].join("\n");
    assert.deepEqual(msgs(claudeTranscriptOutputs(two, "s", () => 1, m2)).map(ids), [["history-image-1", "history-image-2"]]);
  });
});

test("sha256 で決まる物を先に決める: 後の発言の写真（sha256 一致）を先の発言が寸法で取らない", async () => {
  await withDir(async (dir) => {
    const later = png(4032, 3024, "later");
    save(dir, "later.png", later, T0 - 1000); // 先の発言より前に保存された（後の発言の写真）
    const m = await createAttachmentMatcher(dir);
    const t = [userLine([imgB(png(100, 100, "s"))], T0), meta(4032, 3024, T0), asst("x"), userLine([imgB(later)], T0 + 60_000)].join("\n");
    assert.deepEqual(msgs(claudeTranscriptOutputs(t, "s", () => 1, m)).map(ids), [["history-image-1"], ["later.png"]]);
  });
});

test("image-dims: 向きの Exif の後に XMP や 2 つ目の Exif が在っても向きを戻さない", () => {
  const xmp = seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x/>", "latin1"));
  assert.equal(parseImageDims(jpegWith(4032, 3024, [exif(6), xmp]))!.displayWidth, 3024);
  assert.equal(parseImageDims(jpegWith(4032, 3024, [exif(6), exif(1)]))!.displayWidth, 3024);
  assert.equal(parseImageDims(jpegWith(4032, 3024, [xmp, exif(6)]))!.displayWidth, 3024);
});

test("sent-log: 4MiB を越える詰め直しは件数を半分以下に減らし、消された dir は作り直さない", async () => {
  await withDir(async (_d, root) => {
    const log = join(root, "sent-messages.jsonl");
    const big = "あ".repeat(1300);
    for (let i = 0; i < 1500; i++) appendSent(log, { at: i, text: big, files: [], from: web });
    const size = statSync(log).size;
    assert.ok(size <= 4 * 1024 * 1024 + 20_000, `size ${size}`);
    assert.ok(readSent(log).length < 1500);
    const gone = join(root, "gone", "sent-messages.jsonl");
    appendSent(gone, { at: 1, text: "x", files: [], from: web });
    assert.deepEqual(readSent(gone), []);
    assert.throws(() => statSync(join(root, "gone")));
  });
});

// 乱した並び: 発言・写真・寸法・記録の欠けを乱数で作り、出た写真は必ず正しいことを確かめる（種は固定）
test("乱数 200 通り: 出た写真は必ず正しい（印は可）", async () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let run = 0; run < 200; run++) {
    await withDir(async (dir) => {
      const n = 1 + Math.floor(rnd() * 5);
      const dimsPool = [[4032, 3024], [3024, 4032], [3000, 2000]];
      const truth: (string | undefined)[] = [];
      const lines: string[] = [];
      const sent: SentEntry[] = [];
      let t = T0;
      // 付けて外した写真（送っていない）
      const ghosts = Math.floor(rnd() * 3);
      for (let g = 0; g < ghosts; g++) {
        const d = dimsPool[Math.floor(rnd() * 3)]!;
        save(dir, `ghost${g}.png`, png(d[0]!, d[1]!, `g${g}`), T0 - 50_000 + Math.floor(rnd() * 400_000));
      }
      for (let i = 0; i < n; i++) {
        t += 30_000;
        const d = dimsPool[Math.floor(rnd() * 3)]!;
        const file = `f${i}.png`;
        const sha = rnd() < 0.3; // sha256 で決まる（縮められていない）
        const body = png(d[0]!, d[1]!, `f${i}`);
        save(dir, file, body, t - Math.floor(rnd() * 3000));
        const text = rnd() < 0.5 ? "同じ" : "";
        const uuid = `u${i}`;
        const content: unknown[] = text ? [{ type: "text", text }] : [];
        content.push(imgB(sha ? body : png(100, 100, `s${i}`)));
        lines.push(userLine(content, t, { uuid }));
        if (!sha) lines.push(meta(d[0]!, d[1]!, t));
        lines.push(asst(`m${i}`));
        truth.push(file);
        if (rnd() < 0.6) sent.push({ at: t, text, files: [file], from: web, uuid });
      }
      const m = await createAttachmentMatcher(dir);
      const got = msgs(claudeTranscriptOutputs(lines.join("\n"), "s", () => 1, m, sent)).map(ids);
      assert.equal(got.length, n);
      got.forEach((g, i) => assert.ok(g[0] === "history-image-1" || g[0] === truth[i], `run ${run} msg ${i}: ${g[0]} != ${truth[i]}`));
    });
  }
});
