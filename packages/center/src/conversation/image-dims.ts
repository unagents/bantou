/**
 * 画像の寸法を header だけから読む（PNG・JPEG・GIF・WebP）。画素は読まない。
 * JPEG は EXIF の向き（5〜8 は縦横が入れ替わる）を見て、見た目の寸法も返す。
 */
import { closeSync, openSync, readSync } from "node:fs";

export interface ImageDims {
  width: number;
  height: number;
  /** 向きを反映した寸法（JPEG の向き 5〜8 で縦横が入れ替わる）。無ければ width / height と同じ */
  displayWidth: number;
  displayHeight: number;
}

const HEAD_BYTES = 256 * 1024;

const plain = (width: number, height: number): ImageDims => ({ width, height, displayWidth: width, displayHeight: height });

function jpegOrientation(b: Buffer, start: number, end: number): number {
  // APP1 "Exif\0\0" + TIFF
  if (end - start < 14 || b.toString("latin1", start, start + 6) !== "Exif\0\0") return 1;
  const t = start + 6;
  const le = b.toString("latin1", t, t + 2) === "II";
  if (!le && b.toString("latin1", t, t + 2) !== "MM") return 1;
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  try {
    const ifd = t + u32(t + 4);
    if (ifd + 2 > end) return 1;
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > end) return 1;
      if (u16(e) === 0x0112) return u16(e + 8);
    }
  } catch {
    // 読めなければ向き無し
  }
  return 1;
}

export function parseImageDims(b: Buffer): ImageDims | undefined {
  try {
    if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString("latin1", 12, 16) === "IHDR") return plain(b.readUInt32BE(16), b.readUInt32BE(20));
    if (b.length >= 10 && (b.toString("latin1", 0, 6) === "GIF87a" || b.toString("latin1", 0, 6) === "GIF89a")) return plain(b.readUInt16LE(6), b.readUInt16LE(8));
    if (b.length >= 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
      const k = b.toString("latin1", 12, 16);
      if (k === "VP8X") return plain(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
      if (k === "VP8L") {
        const v = b.readUInt32LE(21);
        return plain((v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1);
      }
      if (k === "VP8 ") return plain(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
      return undefined;
    }
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let o = 2;
      let orient = 1;
      let exifSeen = false;
      while (o + 4 <= b.length) {
        if (b[o] !== 0xff) {
          o++;
          continue;
        }
        const m = b[o + 1]!;
        if (m === 0xff) {
          o++;
          continue;
        }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
          o += 2;
          continue;
        }
        const len = b.readUInt16BE(o + 2);
        // Exif の header を持つ最初の APP1 の向きだけを使う（XMP や 2 つ目の Exif で向きを戻さない）
        if (m === 0xe1 && !exifSeen && b.toString("latin1", o + 4, o + 10) === "Exif\0\0") {
          exifSeen = true;
          orient = jpegOrientation(b, o + 4, Math.min(b.length, o + 2 + len));
        }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          const h = b.readUInt16BE(o + 5);
          const w = b.readUInt16BE(o + 7);
          return orient >= 5 && orient <= 8 ? { width: w, height: h, displayWidth: h, displayHeight: w } : plain(w, h);
        }
        o += 2 + len;
      }
    }
  } catch {
    // 読めなければ undefined
  }
  return undefined;
}

export function readImageDims(path: string): ImageDims | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return parseImageDims(buf.subarray(0, n));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
