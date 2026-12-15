/**
 * E1b: 会話の道で resume して起きる時、hub に前の会話が無ければ transcript から前の会話を読んで hub に入れる。
 *
 * - hub は memory だけ（disk に残さない。conversation-hub.ts）。center の再起動の後は印の有る session の hub も空なので、
 *   「1 回だけ」は取らず、resume の度に hub が空なら取り込む（既に在れば二重に入れない）。
 * - claude は jsonl（<CLAUDE_CONFIG_DIR>/projects/<cwd の記号を - にした名前>/<id>.jsonl）。codex は thread/resume の答えの turns。
 * - 出すのは新しい側から hub の上限まで（event-log が古い側を捨て、droppedBefore が付く）。transcript は読むだけ。
 */
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AttachmentRef } from "./types.js";
import type { ConversationHub } from "./conversation-hub.js";
import { createCodexNormalizer } from "./codex-normalize.js";
import { createNormalizer, isExternalUserLine, type NormalizedOutput } from "./normalize.js";
import { classifyStreamLine } from "./types.js";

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
export function latestClaudeSessionId(configDir: string, cwd: string): string | undefined {
  if (!configDir) return undefined;
  let best: { id: string; t: number } | undefined;
  for (const r of [join(configDir, "projects"), join(configDir, ".claude", "projects")]) {
    const d = join(r, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    try {
      for (const f of readdirSync(d)) {
        if (!f.endsWith(".jsonl")) continue;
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

/** 画像の block の数（添付の印。保存した file 名は transcript に無いので名前は付けない） */
function imageRefs(content: unknown): AttachmentRef[] {
  if (!Array.isArray(content)) return [];
  const n = content.filter((b) => isRec(b) && b.type === "image").length;
  return Array.from({ length: n }, (_, i) => ({ id: `history-image-${i + 1}`, name: `image-${i + 1}`, mimeType: "image/*" }));
}

function createClaudeTranscriptReader(sessionId: string, now: () => number) {
  const normalizer = createNormalizer({ now, sessionId });
  const out: NormalizedOutput[] = [];
  const line = (raw: string): void => {
    if (!raw.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRec(value) || (value.type !== "user" && value.type !== "assistant") || !isRec(value.message)) return;
    if (value.isMeta === true) return;
    // LOW-1: サブ agent（sidechain）の行は親の無い本文になるので、assistant・user とも取り込まない
    if (value.isSidechain === true) return;
    try {
      if (value.type === "user") {
        const c = classifyStreamLine(value);
        if (c.kind !== "user") return;
        const content = value.message.content;
        const tail = typeof value.parent_tool_use_id === "string" && value.parent_tool_use_id !== "";
        // transcript の user は center の echo と区別が付かない（origin が無い）ので、文は全部ここで出す。tool_result は normalize に任せる
        const t = userPromptText(content);
        const imgs = imageRefs(content);
        if (!tail && t !== undefined && (t.trim() !== "" || imgs.length > 0)) {
          out.push({ type: "event", event: { kind: "user_message", text: t, ...(imgs.length > 0 ? { attachments: imgs } : {}), from: { kind: isExternalUserLine(value) ? "peer" : "user" }, queued: false, at: now(), sessionId } });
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
  return { line, result: () => out.filter((o) => o.type === "event") };
}

/** claude の jsonl の本文 → 会話の event（古い → 新しい）。読めない行・会話でない行は飛ばす。 */
export function claudeTranscriptOutputs(text: string, sessionId: string, now: () => number = Date.now): NormalizedOutput[] {
  const r = createClaudeTranscriptReader(sessionId, now);
  for (const raw of text.split("\n")) r.line(raw);
  return r.result();
}

/** 非同期版: 一定の行ごとに event loop へ譲る（13 session の移行で loop を数秒止めない）。 */
export async function claudeTranscriptOutputsAsync(text: string, sessionId: string, now: () => number = Date.now): Promise<NormalizedOutput[]> {
  const r = createClaudeTranscriptReader(sessionId, now);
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
export function codexTurnsOutputs(turns: unknown, sessionId: string, now: () => number = Date.now): NormalizedOutput[] {
  if (!Array.isArray(turns)) return [];
  const n = createCodexNormalizer({ now, sessionId });
  const out: NormalizedOutput[] = [];
  for (const turn of turns) {
    if (!isRec(turn)) continue;
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      if (!isRec(item)) continue;
      try {
        if (item.type === "userMessage") {
          const parts = Array.isArray(item.content) ? item.content : [];
          const t = parts.filter((p) => isRec(p) && p.type === "text" && typeof p.text === "string").map((p) => (p as { text: string }).text).join("\n");
          const imgs = parts.filter((p) => isRec(p) && (p.type === "image" || p.type === "localImage")).map((_, i) => ({ id: `history-image-${i + 1}`, name: `image-${i + 1}`, mimeType: "image/*" }));
          if (t.trim() !== "" || imgs.length > 0) out.push({ type: "event", event: { kind: "user_message", text: t, ...(imgs.length > 0 ? { attachments: imgs } : {}), from: { kind: "user" }, queued: false, at: now(), sessionId } });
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
