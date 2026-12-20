/**
 * claude の会話の記録（transcript）から、起動の指示が書かれた事を知る。startup-prompt.ts から移した（add-agent-adapters task 2.2）。
 * 渡した文が type が user の行として書かれたか、の一致だけを見る。会話の本文は保存・配布・log に出さない。
 * stream の session では、会話の本文を画面へ配るのは conversation/event-log.ts（memory だけ）と conversation-hub.ts。disk・log には出さない（docs/design/conversation-view.md 7.2 の決め 2）。
 */
import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { open, readdir, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { markSync, readHead, wasReplaced, type FileMark } from "../shared/file-identity.js";
import { claudeConfigDir, projectDirName } from "./context-usage.js";

/** その session の transcript の dir（claude の設定 dir / projects / cwd から作る名前）。 */
export function transcriptDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(claudeConfigDir(env), "projects", projectDirName(cwd));
}

/**
 * 先頭を照らす byte 数。claude の記録の先頭の行は、同じ dir の別の会話でも
 * `{"parentUuid":null,"isSidechain":false,"userType":"external","cwd":"<同じ cwd>",` まで同じで、sessionId はその後ろに来る
 * （cwd の長さによっては 150 byte 超）。64 byte では見分けられないので 1024 byte にする（毎回読むのはこの分だけ）。
 */
export const TRANSCRIPT_HEAD_BYTES = 1024;

/** 起こす直前の、file の大きさと印（inode・先頭の byte）。 */
export type TranscriptMark = FileMark & { size: number };

/** dir の *.jsonl の名前と、大きさ・印。dir が無ければ空。 */
export function snapshotTranscripts(dir: string): Map<string, TranscriptMark> {
  const out = new Map<string, TranscriptMark>();
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (!n.endsWith(".jsonl")) continue;
    const m = markSync(join(dir, n), TRANSCRIPT_HEAD_BYTES);
    if (m) out.set(n, m); // 消えた・読めない物は載せない
  }
  return out;
}

/** transcript の 1 行が、type が user で本文が prompt と同じか。content は文字列と、block の配列（text）の両方を読む。 */
export function lineMatchesPrompt(line: string, prompt: string): boolean {
  if (!line.includes('"user"')) return false;
  let r: { type?: unknown; message?: { content?: unknown } };
  try {
    r = JSON.parse(line) as typeof r;
  } catch {
    return false;
  }
  if (r.type !== "user") return false;
  const c = r.message?.content;
  const text =
    typeof c === "string"
      ? c
      : Array.isArray(c)
        ? c.map((b) => (typeof b === "object" && b !== null && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : "")).join("")
        : null;
  return text !== null && text.trim() === prompt.trim();
}

/**
 * before（起こす直前の snapshotTranscripts）から増えた分に、prompt と同じ user の行が在るか（同期。claude が終わった時の最後の確かめ）。
 * 記録が遅れて出る事が在り、claude は終わる時に残りを書き出すので、poll の間に合わなかった分をここで拾う。読めない file は飛ばす。
 */
export function promptWritten(dir: string, prompt: string, before: ReadonlyMap<string, TranscriptMark>): boolean {
  for (const [name, now] of snapshotTranscripts(dir)) {
    const prev = before.get(name) ?? null;
    const size = now.size;
    const from = prev && !wasReplaced(prev, now, prev.size, now.head) ? prev.size : 0; // 作り直された物は頭から
    if (size === from) continue;
    try {
      const fd = openSync(join(dir, name), "r");
      try {
        const buf = Buffer.alloc(size - from);
        const n = readSync(fd, buf, 0, buf.length, from);
        if (buf.subarray(0, n).toString("utf8").split("\n").some((l) => lineMatchesPrompt(l, prompt))) return true;
      } finally {
        closeSync(fd);
      }
    } catch {
      // 消えた・読めない
    }
  }
  return false;
}

/** 検知の間隔の目安（ms）。fs.watch は取りこぼすので使わない。 */
export const PROMPT_POLL_MS = 200;
/** 利用者の返事を待つ画面で長く止まっている時の、検知の間隔（ms）。 */
export const PROMPT_POLL_SLOW_MS = 2_000;

export interface PromptWatch {
  /** 止める（冪等。止めた後は読まない）。 */
  stop(): void;
}

/**
 * 起こした後、before（起こす直前の snapshotTranscripts）から増えた分と新しい file だけを読み、渡した prompt と同じ user の行が出たら onSeen を 1 回呼んで止まる。
 * 末尾が途中で切れた行は読み進めず、次の poll で続きから判定する。同じ dir の別の session の行は本文の一致で見分ける。
 */
export function watchPromptSent(opts: {
  dir: string;
  prompt: string;
  before: ReadonlyMap<string, TranscriptMark>;
  onSeen: () => void;
  /** 各 poll の頭で呼ぶ。true なら止める（onSeen は呼ばない）。 */
  stopWhen?: () => boolean;
  /** 次の poll までの間（ms）。関数なら poll のたびに聞く。 */
  intervalMs?: number | (() => number);
}): PromptWatch {
  /** file ごとの、読んだ所までの位置と印。 */
  const seen = new Map<string, { offset: number; mark: FileMark }>();
  for (const [n, m] of opts.before) seen.set(n, { offset: m.size, mark: m });
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;

  const readNew = async (name: string): Promise<boolean> => {
    const file = join(opts.dir, name);
    let fh: FileHandle | null = null;
    try {
      fh = await open(file, "r");
      const st = await fh.stat();
      const head = await readHead(fh, st.size, TRANSCRIPT_HEAD_BYTES);
      const prev = seen.get(name);
      // 消えて作り直された（同じ inode でも、大きくても）file は頭から読む。
      const from = prev && !wasReplaced(prev.mark, st, prev.offset, head) ? prev.offset : 0;
      if (st.size === from) {
        seen.set(name, { offset: from, mark: { dev: st.dev, ino: st.ino, head } });
        return false;
      }
      const buf = Buffer.alloc(st.size - from);
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      const data = buf.subarray(0, bytesRead);
      const lastNl = data.lastIndexOf(0x0a);
      if (lastNl < 0) {
        seen.set(name, { offset: from, mark: { dev: st.dev, ino: st.ino, head } }); // まだ 1 行も完結していない
        return false;
      }
      seen.set(name, { offset: from + lastNl + 1, mark: { dev: st.dev, ino: st.ino, head } });
      return data
        .subarray(0, lastNl)
        .toString("utf8")
        .split("\n")
        .some((l) => lineMatchesPrompt(l, opts.prompt));
    } catch (e) {
      // file が消えた: 次に現れる物は、同じ inode でも別の file。頭から読む。
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") seen.delete(name);
      return false;
    } finally {
      await fh?.close().catch(() => {});
    }
  };

  const tick = async (): Promise<void> => {
    timer = null;
    if (stopped) return;
    if (opts.stopWhen?.()) {
      stopped = true;
      return;
    }
    let found = false;
    try {
      for (const n of await readdir(opts.dir)) {
        if (stopped) return;
        if (!n.endsWith(".jsonl")) continue;
        if (await readNew(n)) {
          found = true;
          break;
        }
      }
    } catch {
      // dir がまだ無い・読めない: 次の poll で再試行
    }
    if (stopped) return;
    if (found) {
      stopped = true;
      opts.onSeen();
      return;
    }
    schedule();
  };
  const schedule = (): void => {
    const every = typeof opts.intervalMs === "function" ? opts.intervalMs() : opts.intervalMs;
    timer = setTimeout(() => void tick(), every ?? PROMPT_POLL_MS);
    timer.unref();
  };

  schedule();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
