/**
 * 送った発言の記録（session の dir に追記の 1 行 1 件の file）。
 * center が claude / codex へ発言を渡す時に「どの発言に、どの保存した画像を、どの順で付けたか」「送り手は誰か」を残す。
 * 起こし直した時の履歴は、transcript から作る前にこの記録を使う（claude が 2576px 超の画像を縮めて transcript に書くと sha256 が合わない為）。
 * 壊れていても・無くても起動を止めない（読めない行は飛ばす）。権限 600。大きさに上限（新しい方から SENT_LOG_MAX 件）。
 */
import { appendFileSync, chmodSync, closeSync, openSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ClientRef } from "./types.js";

export const SENT_LOG_MAX = 2000;
const TEXT_MAX = 4000;
const READ_MAX_BYTES = 8 * 1024 * 1024;

export interface SentEntry {
  at: number;
  /** 発言の文（先頭 TEXT_MAX 文字） */
  text: string;
  /** 付けた画像の保存済みの file 名（付けた順） */
  files: string[];
  from: ClientRef;
  /** claude へ付けた uuid（transcript に同じ uuid が残る時の結び付け） */
  uuid?: string;
  /** codex の会話の id（thread の id）。codex の発言は、会話の id と順が合う時だけ使う */
  thread?: string;
  /** claude の会話の id（session id）。起こし直しで「届かなかった」を判定する時、今の会話の記録だけを使う為。無い行は出さない */
  sid?: string;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 追記する。失敗は握りつぶす（発言を妨げない）。古い分が多くなったら新しい方 SENT_LOG_MAX 件に詰める。 */
export function appendSent(path: string | undefined, e: SentEntry): void {
  if (!path) return;
  try {
    // 消された session の dir は作り直さない（dir が無ければ追記は失敗して握りつぶす）
    const line = JSON.stringify({ ...e, text: e.text.length > TEXT_MAX ? e.text.slice(0, TEXT_MAX) : e.text }) + "\n";
    appendFileSync(path, line, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // 権限を直せなくても続ける
    }
    if (statSync(path).size > READ_MAX_BYTES / 2) compactSent(path);
  } catch {
    // 記録できなくても発言は止めない
  }
}

function compactSent(path: string): void {
  try {
    let keep = readSent(path);
    let body = keep.map((x) => JSON.stringify(x) + "\n").join("");
    // 2,000 件でも大きい時は、件数を半分ずつ減らして閾値の半分以下にする（次の発言でまた詰め直さない）
    while (keep.length > 1 && Buffer.byteLength(body) > READ_MAX_BYTES / 2) {
      keep = keep.slice(Math.ceil(keep.length / 2));
      body = keep.map((x) => JSON.stringify(x) + "\n").join("");
    }
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, body, { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // 詰められなくても続ける
  }
}

/** 読む（古い → 新しい）。無い・壊れている・読めない行は飛ばす。新しい方から SENT_LOG_MAX 件まで。 */
export function readSent(path: string | undefined, max = SENT_LOG_MAX): SentEntry[] {
  if (!path) return [];
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - READ_MAX_BYTES);
    fd = openSync(path, "r");
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    if (start > 0) text = text.slice(text.indexOf("\n") + 1);
    const out: SentEntry[] = [];
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      try {
        const v: unknown = JSON.parse(raw);
        if (!isRec(v) || typeof v.at !== "number" || typeof v.text !== "string" || !Array.isArray(v.files) || !isRec(v.from) || typeof v.from.kind !== "string") continue;
        if (!v.files.every((f) => typeof f === "string")) continue;
        const from: ClientRef = { kind: v.from.kind };
        if (typeof v.from.id === "string") from.id = v.from.id;
        if (typeof v.from.label === "string") from.label = v.from.label;
        out.push({ at: v.at, text: v.text, files: v.files as string[], from, ...(typeof v.uuid === "string" ? { uuid: v.uuid } : {}), ...(typeof v.thread === "string" ? { thread: v.thread } : {}), ...(typeof v.sid === "string" && v.sid !== "" ? { sid: v.sid } : {}) });
      } catch {
        // 壊れた行は飛ばす
      }
    }
    return out.length > max ? out.slice(out.length - max) : out;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** 発言の記録の file（<session dir>/sent-messages.jsonl）。attachments の dir の親。 */
export function sentLogPathOf(attachmentsDir: string): string {
  return `${dirname(attachmentsDir)}/sent-messages.jsonl`;
}

/** 記録を発言に突き合わせる物（transcript を古い → 新しいへ読む間、使った行を覚える） */
export interface SentClaimer {
  /** uuid が一致する記録を 1 件取る（uuid の無い記録・uuid が違う記録は使わない）。枚数が違えば使わない。取った行は二度使わない。 */
  claim(q: { images: number; uuids?: (string | undefined)[] }): SentEntry | undefined;
  /** 記録が使う file（他の発言の画像の候補から外す為） */
  claimedFiles(): Set<string>;
}

export function createSentClaimer(entries: readonly SentEntry[]): SentClaimer {
  const used = new Set<SentEntry>();
  const byUuid = new Map<string, SentEntry>();
  for (const e of entries) if (e.uuid) byUuid.set(e.uuid, e);
  return {
    claim({ images, uuids }) {
      for (const u of uuids ?? []) {
        const e = u ? byUuid.get(u) : undefined;
        if (e && !used.has(e) && e.files.length === images) {
          used.add(e);
          return e;
        }
      }
      return undefined;
    },
    claimedFiles() {
      const s = new Set<string>();
      for (const e of entries) for (const f of e.files) s.add(f);
      return s;
    },
  };
}

/**
 * codex: この会話（thread）の記録を、rollout の利用者の発言（古い → 新しい）へ後ろから順に当てる。
 * 全部の組で文（記録の文が先頭に合う）と画像の枚数が合う時だけ当てる。1 つでも合わなければ全部使わない（違う写真を出さない）。
 */
export function alignThreadSent(entries: readonly SentEntry[], thread: string, msgs: readonly { text: string; images: number }[]): (SentEntry | undefined)[] {
  const mine = entries.filter((e) => e.thread === thread);
  const out: (SentEntry | undefined)[] = msgs.map(() => undefined);
  if (mine.length === 0 || mine.length > msgs.length) return out;
  const off = msgs.length - mine.length;
  for (let i = 0; i < mine.length; i++) {
    const e = mine[i]!;
    const m = msgs[off + i]!;
    const a = e.text.trim();
    const b = m.text.trim();
    if (e.files.length !== m.images || !(b === a || (a !== "" && b.startsWith(a)))) return out;
  }
  for (let i = 0; i < mine.length; i++) out[off + i] = mine[i];
  return out;
}
