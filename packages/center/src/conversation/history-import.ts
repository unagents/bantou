/**
 * E1b: 会話の道で resume して起きる時、hub に前の会話が無ければ transcript から前の会話を読んで hub に入れる。
 *
 * - hub は memory だけ（disk に残さない。conversation-hub.ts）。center の再起動の後は印の有る session の hub も空なので、
 *   「1 回だけ」は取らず、resume の度に hub が空なら取り込む（既に在れば二重に入れない）。
 * - claude は jsonl（<CLAUDE_CONFIG_DIR>/projects/<cwd の記号を - にした名前>/<id>.jsonl）。codex は thread/resume の答えの turns。
 * - 出すのは新しい側から hub の上限まで（event-log が古い側を捨て、droppedBefore が付く）。transcript は読むだけ。
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { AttachmentRef } from "./types.js";
import type { ConversationHub } from "./conversation-hub.js";
import { createCodexNormalizer } from "./codex-normalize.js";
import { createNormalizer, IMAGE_META_TEXT, isExternalUserLine, type NormalizedOutput } from "./normalize.js";
import { classifyStreamLine, type ClientRef } from "./types.js";
import { readImageDims, type ImageDims } from "./image-dims.js";
import { alignThreadSent, createSentClaimer, type SentEntry } from "./sent-log.js";

/** 読む jsonl の上限（末尾からこれだけ）。hub の上限（2 MiB・2000 件）より十分大きい */
export const TRANSCRIPT_MAX_READ_BYTES = 16 * 1024 * 1024;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** hub にその session の event がまだ無いか */
export function hubIsEmpty(hub: ConversationHub, session: string): boolean {
  return hub.page(session, { latest: true }, 1).headSeq === 0;
}

/**
 * claude の jsonl の場所。id が在れば、cwd の project dir を先に見て、無ければ projects の下の各 dir を `<id>.jsonl` で探す（非同期）。
 * （path の変更などで cwd が替わった session の履歴も出す。id が無い時の探し = latestClaudeSessionId は cwd の dir だけ）
 */
export async function findClaudeTranscript(configDir: string, cwd: string, id: string): Promise<string | undefined> {
  if (!configDir || !id || /[\\/]/.test(id)) return undefined;
  const roots = [join(configDir, "projects"), join(configDir, ".claude", "projects")];
  for (const r of roots) {
    const direct = join(r, cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
    if (existsSync(direct)) return direct;
  }
  for (const r of roots) {
    let dirs: string[];
    try {
      dirs = await readdir(r);
    } catch {
      continue;
    }
    for (const d of dirs) {
      const f = join(r, d, `${id}.jsonl`);
      try {
        if ((await stat(f)).isFile()) return f;
      } catch {
        // 無ければ次
      }
    }
  }
  return undefined;
}

/** E1d: cwd の project dir で最新（mtime）の jsonl の id（`claude --continue` と同じ選び方）。無ければ undefined。 */
/** 一時チャット（sub）の claude の session id。「最新の会話を選ぶ」から除く（main を起こし直した時に掴まない）。 */
const tempClaudeSessionIds = new Set<string>();
export const addTempClaudeSessionId = (id: string): void => void tempClaudeSessionIds.add(id);
export const isTempClaudeSessionId = (id: string): boolean => tempClaudeSessionIds.has(id);

export function latestClaudeSessionId(configDir: string, cwd: string, exclude?: Iterable<string>): string | undefined {
  if (!configDir) return undefined;
  const ex = new Set([...tempClaudeSessionIds, ...(exclude ?? [])]);
  let best: { id: string; t: number } | undefined;
  for (const r of [join(configDir, "projects"), join(configDir, ".claude", "projects")]) {
    const d = join(r, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    try {
      for (const f of readdirSync(d)) {
        if (!f.endsWith(".jsonl") || ex.has(f.slice(0, -6))) continue;
        const t = statSync(join(d, f)).mtimeMs;
        if (!best || t > best.t) best = { id: f.slice(0, -6), t };
      }
    } catch {
      // 無ければ次
    }
  }
  return best?.id;
}

/** file の末尾（上限まで）を読む。上限で切れたら最初の欠けた行を捨てる。読むだけ。 */
export function readTranscriptTail(path: string, maxBytes = TRANSCRIPT_MAX_READ_BYTES): string | undefined {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - maxBytes);
    fd = openSync(path, "r");
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl < 0 ? "" : text.slice(nl + 1);
    }
    return text;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** 非同期版: event loop を止めずに末尾（上限まで）を chunk で読む。 */
export async function readTranscriptTailAsync(path: string, maxBytes = TRANSCRIPT_MAX_READ_BYTES): Promise<string | undefined> {
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const size = (await stat(path)).size;
    const start = Math.max(0, size - maxBytes);
    fh = await open(path, "r");
    const chunks: Buffer[] = [];
    const CHUNK = 1024 * 1024;
    for (let pos = start; pos < size; ) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead <= 0) break;
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
    let text = Buffer.concat(chunks).toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      text = nl < 0 ? "" : text.slice(nl + 1);
    }
    return text;
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => {});
  }
}

function userPromptText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.filter((b) => isRec(b) && b.type === "text" && typeof b.text === "string").map((b) => (b as { text: string }).text);
  if (parts.length) return parts.join("\n");
  // 画像だけの発言: 文は空のまま（表示・記録の側が「（画像）」にする）
  return content.some((b) => isRec(b) && b.type === "image") ? "" : undefined;
}

const SAVED_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|gif|webp)$/i;

/** session の attachments の直下の保存済みの画像と、transcript の画像（base64）を突き合わせる物。 */
export interface AttachmentMatcher {
  /** base64 の画像 → 一致した保存済みの file 名（無ければ undefined） */
  match(base64: string): string | undefined;
  /** この path が attachments 直下の保存済みの file か（codex の localImage 用）→ file 名 */
  byPath(path: string): string | undefined;
  /**
   * 縮められた画像（sha256 が合わない）の候補: 寸法（向き反映の前後どちらか）が (w,h) で、file の時刻が afterMs より後・beforeMs 以前の file 名（時刻の古い順）。
   * 寸法は header だけを読み、読んだ結果は使い回す（呼ばれた時だけ読む）。
   */
  byDims?(w: number, h: number, afterMs: number, beforeMs: number): string[];
}

/**
 * attachments の dir を 1 回だけ列挙し（名前・大きさだけ。読まない）、突き合わせる物を作る。
 * 起動を遅くしない: 大きさが同じ候補だけ読んで sha256 を取り、file ごとに 1 回だけ（結果を使い回す）。dir が無い・読めなければ何も一致しない物。
 */
export async function createAttachmentMatcher(dir: string): Promise<AttachmentMatcher> {
  const root = resolve(dir);
  const bySize = new Map<number, string[]>();
  const names = new Set<string>();
  const mtimes = new Map<string, number>();
  try {
    for (const f of await readdir(root)) {
      if (!SAVED_NAME.test(f)) continue;
      try {
        const st = await stat(join(root, f));
        if (!st.isFile()) continue;
        names.add(f);
        mtimes.set(f, st.mtimeMs);
        const l = bySize.get(st.size);
        if (l) l.push(f);
        else bySize.set(st.size, [f]);
      } catch {
        // 読めない file は飛ばす
      }
    }
  } catch {
    // dir が無ければ空
  }
  const hashes = new Map<string, string | null>();
  const hashOf = (f: string): string | null => {
    let h = hashes.get(f);
    if (h === undefined) {
      try {
        h = createHash("sha256").update(readFileSync(join(root, f))).digest("hex");
      } catch {
        h = null;
      }
      hashes.set(f, h);
    }
    return h;
  };
  const dimCache = new Map<string, ImageDims | null>();
  const dimsOf = (f: string): ImageDims | null => {
    let d = dimCache.get(f);
    if (d === undefined) {
      d = readImageDims(join(root, f)) ?? null;
      dimCache.set(f, d);
    }
    return d;
  };
  return {
    byDims(w, h, afterMs, beforeMs) {
      const out: string[] = [];
      for (const [f, t] of mtimes) {
        if (t <= afterMs || t > beforeMs) continue;
        const d = dimsOf(f);
        if (!d) continue;
        if ((d.width === w && d.height === h) || (d.displayWidth === w && d.displayHeight === h)) out.push(f);
      }
      return out.sort((a, b) => mtimes.get(a)! - mtimes.get(b)!);
    },
    match(base64) {
      if (bySize.size === 0 || typeof base64 !== "string" || base64 === "") return undefined;
      const body = Buffer.from(base64, "base64");
      const cands = bySize.get(body.length);
      if (!cands) return undefined;
      const want = createHash("sha256").update(body).digest("hex");
      return cands.find((f) => hashOf(f) === want);
    },
    byPath(path) {
      const f = basename(path);
      return names.has(f) && resolve(dirname(path)) === root ? f : undefined;
    },
  };
}

const placeholder = (i: number, mimeType = "image/*"): AttachmentRef => ({ id: `history-image-${i + 1}`, name: `image-${i + 1}`, mimeType });
const savedRef = (file: string, mimeType: string | undefined): AttachmentRef => ({ id: file, name: file, mimeType: mimeType || "image/*" });

/** 画像の block → 添付の印。保存済みの file と一致すれば file 名を id にする（写真を読む URL が作れる）。一致しなければ仮の印（名前は付けない） */
function imageRefs(content: unknown, matcher?: AttachmentMatcher): AttachmentRef[] {
  if (!Array.isArray(content)) return [];
  const refs: AttachmentRef[] = [];
  for (const b of content) {
    if (!isRec(b) || b.type !== "image") continue;
    const src = isRec(b.source) ? b.source : undefined;
    const mime = src && typeof src.media_type === "string" ? src.media_type : undefined;
    const file = matcher && src && src.type === "base64" && typeof src.data === "string" ? matcher.match(src.data) : undefined;
    refs.push(file ? savedRef(file, mime) : placeholder(refs.length, mime));
  }
  return refs;
}

/** queued_command の発言の出し方: 利用者の発言は user、messenger 等の peer は peer、それ以外（task の知らせ・plugin・hook 等）は出さない */
function queuedFrom(att: Record<string, unknown>): "user" | "peer" | undefined {
  if (att.isMeta === true) return undefined;
  if (typeof att.commandMode === "string" && att.commandMode !== "prompt") return undefined;
  const origin = att.origin;
  if (origin === undefined || origin === null) return "user";
  if (!isRec(origin) || typeof origin.kind !== "string") return undefined;
  if (origin.kind === "peer") return "peer";
  return ["center", "user", "sdk", "stdin", "human"].includes(origin.kind) ? "user" : undefined;
}

/** 文が利用者の発言でなく claude / harness の差し込みの形か */
const INJECTED_TEXT = /^\s*<(system-reminder|task-notification|local-command-|command-name|user-prompt-submit-hook|bash-)/;

const ORIGINAL_DIMS = /original (\d+)x(\d+), displayed at/g;
/** 縮めた時刻の許容: file の保存が発言よりこれだけ後でも同じ発言の物とみなす（時計の丸め） */
const SAVE_SLACK_MS = 2000;

function blockMimes(content: unknown): (string | undefined)[] {
  if (!Array.isArray(content)) return [];
  return content.filter((b) => isRec(b) && b.type === "image").map((b) => (isRec(b) && isRec(b.source) && typeof b.source.media_type === "string" ? b.source.media_type : undefined));
}

function createClaudeTranscriptReader(sessionId: string, now: () => number, matcher?: AttachmentMatcher, sent?: readonly SentEntry[]) {
  const normalizer = createNormalizer({ now, sessionId });
  const out: NormalizedOutput[] = [];
  const claimer = sent && sent.length > 0 ? createSentClaimer(sent) : undefined;
  // 画像に当てた file（記録の file・sha256 が合った file・寸法で決めた file）。同じ file を 2 つの発言に当てない
  const used = new Set<string>(claimer ? claimer.claimedFiles() : []);
  // 縮められた画像（印のまま）を持つ発言。次の meta の行の「original WxH」で寸法が分かる。決めるのは最後（sha256・記録で決まる物を全部決めてから）
  type Pend = { refs: AttachmentRef[]; idx: number[]; ts: number | undefined; dims: { w: number; h: number }[] };
  const pends: Pend[] = [];
  let pend: Pend | undefined;
  const flushPending = (): void => {
    pend = undefined;
  };
  const settleDims = (): void => {
    if (!matcher?.byDims) return;
    for (const p of pends) {
      if (p.ts === undefined || p.dims.length !== p.idx.length) continue;
      const groups = new Map<string, number[]>();
      p.idx.forEach((ri, k) => {
        const d = p.dims[k]!;
        const key = `${d.w}x${d.h}`;
        const l = groups.get(key);
        if (l) l.push(ri);
        else groups.set(key, [ri]);
      });
      for (const [key, list] of groups) {
        // この発言の同じ寸法の未決の画像が 1 つだけ、かつ（発言の時刻 +2 秒以内に保存された）未決の同じ寸法の file が session 全体で 1 つだけの時だけ当てる
        if (list.length !== 1) continue;
        const [w, h] = key.split("x").map(Number) as [number, number];
        const cands = matcher.byDims(w, h, -Infinity, p.ts + SAVE_SLACK_MS).filter((f) => !used.has(f));
        if (cands.length !== 1) continue;
        used.add(cands[0]!);
        p.refs[list[0]!] = savedRef(cands[0]!, p.refs[list[0]!]!.mimeType);
      }
    }
  };
  /** 発言の画像の印と送り手。記録（在れば）→ sha256 → 後で寸法、の順 */
  const resolve = (content: unknown, uuids: (string | undefined)[], ts: number | undefined, claimable: boolean): { refs: AttachmentRef[]; from?: ClientRef } => {
    const n = Array.isArray(content) ? content.filter((b) => isRec(b) && b.type === "image").length : 0;
    const e = claimable && claimer ? claimer.claim({ images: n, uuids }) : undefined;
    if (e && n > 0) {
      const mimes = blockMimes(content);
      return { refs: e.files.map((f, i) => savedRef(f, mimes[i])), from: e.from };
    }
    const refs = imageRefs(content, matcher);
    const idx: number[] = [];
    refs.forEach((r, i) => (r.id.startsWith("history-image-") ? idx.push(i) : used.add(r.id)));
    if (idx.length > 0 && matcher?.byDims) {
      pend = { refs, idx, ts, dims: [] };
      pends.push(pend);
    }
    return { refs, ...(e ? { from: e.from } : {}) };
  };
  // 動作中に送った発言（queued_command）の文。同じ発言は直後の user の行にも在るので、二重に出さない（assistant の行が来たら捨てる）
  let pendingQueued: { uuid?: string; text: string }[] = [];
  // 起こし直しの判定用: transcript に在る uuid、各 event の行の時刻、最初の行の時刻
  const seen = new Set<string>();
  const outTs: (number | undefined)[] = [];
  let firstTs: number | undefined;
  const line = (raw: string): void => {
    if (!raw.trim()) return;
    curTs = undefined;
    lineInner(raw);
    if (curTs !== undefined && firstTs === undefined) firstTs = curTs;
    while (outTs.length < out.length) outTs.push(curTs);
  };
  let curTs: number | undefined;
  const lineInner = (raw: string): void => {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
    const tsOf = (v: Record<string, unknown>): number | undefined => {
      const t = typeof v.timestamp === "string" ? Date.parse(v.timestamp) : NaN;
      return Number.isFinite(t) ? t : undefined;
    };
    if (isRec(value)) {
      curTs = tsOf(value);
      if (typeof value.uuid === "string") seen.add(value.uuid);
      if (isRec(value.attachment) && typeof value.attachment.source_uuid === "string") seen.add(value.attachment.source_uuid);
    }
    if (isRec(value) && value.type === "attachment" && isRec(value.attachment) && value.attachment.type === "queued_command") {
      if (value.isSidechain === true) return;
      const att = value.attachment;
      const from = queuedFrom(att);
      if (!from) return;
      const t = userPromptText(att.prompt);
      if (t === undefined || INJECTED_TEXT.test(t) || IMAGE_META_TEXT.test(t)) return;
      const hasImg = Array.isArray(att.prompt) && att.prompt.some((b) => isRec(b) && b.type === "image");
      if (t.trim() === "" && !hasImg) return;
      flushPending();
      const ts = tsOf(value);
      const uuids = [typeof att.source_uuid === "string" ? att.source_uuid : undefined];
      const r = resolve(att.prompt, uuids, ts, from === "user");
      pendingQueued.push({ ...(typeof value.uuid === "string" ? { uuid: value.uuid } : {}), text: t.trim() });
      out.push({ type: "event", event: { kind: "user_message", text: t, ...(r.refs.length > 0 ? { attachments: r.refs } : {}), from: r.from ?? { kind: from }, queued: false, at: now(), sessionId } });
      return;
    }
    if (!isRec(value) || (value.type !== "user" && value.type !== "assistant") || !isRec(value.message)) return;
    if (value.type === "assistant") {
      pendingQueued = [];
      flushPending();
    }
    // 「[Image: original WxH, displayed at …]」の meta の文は、isMeta でなくても会話に出さない（寸法の突き合わせにだけ使う）
    if (value.type === "user") {
      const mt = userPromptText(value.message.content);
      if (mt !== undefined && IMAGE_META_TEXT.test(mt)) {
        if (pend) for (const m of mt.matchAll(ORIGINAL_DIMS)) pend.dims.push({ w: Number(m[1]), h: Number(m[2]) });
        return;
      }
    }
    if (value.isMeta === true) {
      // claude が画像を縮めた時の「original WxH, displayed at …」の meta の行（利用者の発言ではない）。直前の発言の縮められた画像に当てる
      if (pend && value.type === "user") {
        const mt = userPromptText(value.message.content);
        if (mt) for (const m of mt.matchAll(ORIGINAL_DIMS)) pend.dims.push({ w: Number(m[1]), h: Number(m[2]) });
      }
      return;
    }
    // LOW-1: サブ agent（sidechain）の行は親の無い本文になるので、assistant・user とも取り込まない
    if (value.isSidechain === true) return;
    try {
      if (value.type === "user") {
        flushPending();
        const c = classifyStreamLine(value);
        if (c.kind !== "user") return;
        const content = value.message.content;
        const tail = typeof value.parent_tool_use_id === "string" && value.parent_tool_use_id !== "";
        // transcript の user は center の echo と区別が付かない（origin が無い）ので、文は全部ここで出す。tool_result は normalize に任せる
        const t = userPromptText(content);
        // queued_command で出した発言と同じ（uuid 一致、または中身が同じで順が前）なら出さない
        const dupIdx = tail || t === undefined ? -1 : pendingQueued.findIndex((q) => (typeof value.uuid === "string" && q.uuid === value.uuid) || q.text === t.trim());
        if (dupIdx >= 0) pendingQueued.splice(dupIdx, 1);
        if (!tail && dupIdx < 0 && t !== undefined) {
          const external = isExternalUserLine(value);
          const ts = tsOf(value);
          const hasImg = Array.isArray(content) && content.some((b) => isRec(b) && b.type === "image");
          if (t.trim() !== "" || hasImg) {
            const r = resolve(content, [typeof value.uuid === "string" ? value.uuid : undefined], ts, !external);
                  out.push({ type: "event", event: { kind: "user_message", text: t, ...(r.refs.length > 0 ? { attachments: r.refs } : {}), from: r.from ?? { kind: external ? "peer" : "user" }, queued: false, at: now(), sessionId } });
          }
        }
        out.push(...normalizer.push(c).filter((o) => !(o.type === "event" && o.event.kind === "user_message")));
      } else {
        const c = classifyStreamLine(value);
        if (c.kind === "assistant") out.push(...normalizer.push(c));
      }
    } catch {
      // 1 行の失敗で全体を捨てない
    }
  };
  return {
    line,
    result: () => {
      flushPending();
      settleDims();
      // 起こし直し: 記録に在って transcript のどこにも uuid が無い発言（今の会話・利用者の発言のみ）を「届いていない」印つきで、時刻の位置へ入れる
      const missing: SentEntry[] = (sent ?? []).filter(
        (e) => e.sid === sessionId && e.uuid !== undefined && !seen.has(e.uuid) && e.from.kind !== "center" && e.from.kind !== "peer" && firstTs !== undefined && e.at >= firstTs - SAVE_SLACK_MS,
      );
      const items = out.map((o, i) => ({ o, ts: outTs[i] }));
      for (const e of missing) {
        const ev: NormalizedOutput = {
          type: "event",
          event: { kind: "user_message", text: e.text, ...(e.files.length > 0 ? { attachments: e.files.map((f) => savedRef(f, undefined)) } : {}), from: e.from, queued: false, undelivered: true, at: now(), sessionId },
        };
        const at = items.findIndex((x) => x.ts !== undefined && x.ts > e.at);
        items.splice(at < 0 ? items.length : at, 0, { o: ev, ts: e.at });
      }
      return items.map((x) => x.o).filter((o) => o.type === "event");
    },
  };
}

/** claude の jsonl の本文 → 会話の event（古い → 新しい）。読めない行・会話でない行は飛ばす。 */
export function claudeTranscriptOutputs(text: string, sessionId: string, now: () => number = Date.now, matcher?: AttachmentMatcher, sent?: readonly SentEntry[]): NormalizedOutput[] {
  const r = createClaudeTranscriptReader(sessionId, now, matcher, sent);
  for (const raw of text.split("\n")) r.line(raw);
  return r.result();
}

/** 非同期版: 一定の行ごとに event loop へ譲る（13 session の移行で loop を数秒止めない）。 */
export async function claudeTranscriptOutputsAsync(text: string, sessionId: string, now: () => number = Date.now, matcher?: AttachmentMatcher, sent?: readonly SentEntry[]): Promise<NormalizedOutput[]> {
  const r = createClaudeTranscriptReader(sessionId, now, matcher, sent);
  let pos = 0;
  let n = 0;
  while (pos < text.length) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    r.line(text.slice(pos, nl));
    pos = nl + 1;
    if (++n % 200 === 0) await new Promise<void>((res) => setImmediate(res));
  }
  return r.result();
}

/** codex の thread の turns → 会話の event（古い → 新しい）。 */
export function codexTurnsOutputs(turns: unknown, sessionId: string, now: () => number = Date.now, matcher?: AttachmentMatcher, sent?: readonly SentEntry[]): NormalizedOutput[] {
  if (!Array.isArray(turns)) return [];
  const n = createCodexNormalizer({ now, sessionId });
  const out: NormalizedOutput[] = [];
  const userParts = (item: Record<string, unknown>): unknown[] => (Array.isArray(item.content) ? item.content : []);
  const isImg = (p: unknown): p is Record<string, unknown> => isRec(p) && (p.type === "image" || p.type === "localImage");
  const textOf = (item: Record<string, unknown>): string => userParts(item).filter((p) => isRec(p) && p.type === "text" && typeof p.text === "string").map((p) => (p as { text: string }).text).join("\n");
  // 記録は、会話の id（thread の id）が一致し、順・文・枚数が全部合う時だけ使う
  const all: { text: string; images: number }[] = [];
  for (const turn of turns) {
    if (!isRec(turn)) continue;
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      if (isRec(item) && item.type === "userMessage" && (textOf(item).trim() !== "" || userParts(item).some(isImg))) all.push({ text: textOf(item), images: userParts(item).filter(isImg).length });
    }
  }
  const aligned = sent && sent.length > 0 ? alignThreadSent(sent, sessionId, all) : [];
  let k = 0;
  for (const turn of turns) {
    if (!isRec(turn)) continue;
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      if (!isRec(item)) continue;
      try {
        if (item.type === "userMessage") {
          const t = textOf(item);
          const imgs: AttachmentRef[] = [];
          for (const p of userParts(item)) {
            if (!isImg(p)) continue;
            let file: string | undefined;
            if (matcher && p.type === "localImage" && typeof p.path === "string") file = matcher.byPath(p.path);
            else if (matcher && typeof p.url === "string") {
              const m = /^data:[^;,]*;base64,(.*)$/s.exec(p.url);
              if (m) file = matcher.match(m[1]!);
            }
            imgs.push(file ? savedRef(file, undefined) : placeholder(imgs.length));
          }
          const shown = t.trim() !== "" || imgs.length > 0;
          const e = shown ? aligned[k++] : undefined;
          // rollout の path・data で決まった写真を先に使う。決まらない所だけ、合った記録の file で埋める（食い違えば rollout の物）
          const refs = e && imgs.length > 0 ? imgs.map((r, i) => (r.id.startsWith("history-image-") && e.files[i] ? savedRef(e.files[i]!, undefined) : r)) : imgs;
          if (shown) out.push({ type: "event", event: { kind: "user_message", text: t, ...(refs.length > 0 ? { attachments: refs } : {}), from: e?.from ?? { kind: "user" }, queued: false, at: now(), sessionId } });
          continue;
        }
        out.push(...n.push({ method: "item/completed", params: { item } }));
      } catch {
        // 読めない item は飛ばす
      }
    }
    if (isRec(turn) && typeof turn.status === "string" && turn.status !== "inProgress") out.push(...n.push({ method: "turn/completed", params: { turn } }));
  }
  return out.filter((o) => o.type === "event");
}

/** hub が空なら入れる。入れた件数（空でなければ 0）。 */
export function importHistoryIfEmpty(hub: ConversationHub, session: string, outputs: NormalizedOutput[]): number {
  if (outputs.length === 0 || !hubIsEmpty(hub, session)) return 0;
  return hub.push(session, outputs).length;
}
