/**
 * 起動の指示（claude の引数 `-- "指示文"` で渡す、起動直後の最初の指示）まわりの部品。
 * - 引数で渡せる長さか（OS の上限）
 * - 動き始めた事の検知: 渡した文が transcript に type が user の行として書かれたか、の一致だけを見る。
 *   docs/design/external-memory.md の「transcript は読まない」は記憶の素材として会話を読まない決定で、この使い方（渡した文が書かれたかの一致だけ）は当たらない。
 *   会話の本文は保存・配布・log に出さない。
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { claudeConfigDir, projectDirName } from "./context-usage.js";

/** Linux の 1 引数の上限（MAX_ARG_STRLEN = 131072。末尾の NUL を含む）。 */
export const MAX_ARG_BYTES_LINUX = 131_072;
/** macOS は argv と env の合計で約 1MB。env と他の引数の分を残した、指示文 1 つの上限。 */
export const MAX_PROMPT_BYTES_DARWIN = 800_000;

/** この長さ（byte。UTF-8）の指示文を、1 つの引数として渡せるか。 */
export function canPassPromptAsArg(prompt: string, platform: NodeJS.Platform = process.platform): boolean {
  const bytes = Buffer.byteLength(prompt, "utf8");
  return platform === "darwin" ? bytes <= MAX_PROMPT_BYTES_DARWIN : bytes < MAX_ARG_BYTES_LINUX;
}

/** その session の transcript の dir（claude の設定 dir / projects / cwd から作る名前）。 */
export function transcriptDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(claudeConfigDir(env), "projects", projectDirName(cwd));
}

/** dir の *.jsonl の名前と大きさ。dir が無ければ空。 */
export function snapshotTranscripts(dir: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (!n.endsWith(".jsonl")) continue;
    try {
      out.set(n, statSync(join(dir, n)).size);
    } catch {
      // 消えた
    }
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
export function promptWritten(dir: string, prompt: string, before: ReadonlyMap<string, number>): boolean {
  for (const [name, size] of snapshotTranscripts(dir)) {
    const old = before.get(name) ?? 0;
    const from = size < old ? 0 : old; // 作り直された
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
  before: Map<string, number>;
  onSeen: () => void;
  /** 各 poll の頭で呼ぶ。true なら止める（onSeen は呼ばない）。 */
  stopWhen?: () => boolean;
  /** 次の poll までの間（ms）。関数なら poll のたびに聞く。 */
  intervalMs?: number | (() => number);
}): PromptWatch {
  const offsets = new Map(opts.before);
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;

  const readNew = async (name: string): Promise<boolean> => {
    const file = join(opts.dir, name);
    let size: number;
    try {
      size = (await stat(file)).size;
    } catch {
      return false;
    }
    let from = offsets.get(name) ?? 0;
    if (size < from) from = 0; // 作り直された
    if (size === from) return false;
    const fh = await open(file, "r");
    try {
      const buf = Buffer.alloc(size - from);
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      const data = buf.subarray(0, bytesRead);
      const lastNl = data.lastIndexOf(0x0a);
      if (lastNl < 0) {
        offsets.set(name, from); // まだ 1 行も完結していない
        return false;
      }
      offsets.set(name, from + lastNl + 1);
      return data
        .subarray(0, lastNl)
        .toString("utf8")
        .split("\n")
        .some((l) => lineMatchesPrompt(l, opts.prompt));
    } finally {
      await fh.close();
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

/**
 * claude が入力欄を出す前に、利用者の返事を待って止まる画面の文（照合は字抜けを許す。remote-control.ts の fuzzyIndexOf。drops は文言の長さの 2 割程度）。
 * どちらも、起動の指示は返事の後に送られる。信頼するかは利用者の判断で、center は答えない。
 * - 作業フォルダの信頼の確認（`Accessing workspace:`）。
 * - `--add-dir` で渡したフォルダの確認（`Adding a new directory:`）。信頼していないフォルダごとに、起動のたびに出る。
 *   既定の選択は、起動の指示が在ると「No, exit」（Enter だけで claude が終わる）。
 *   center は参照フォルダを `--add-dir` では渡さない（`--settings` の permissions.additionalDirectories と `--plugin-dir`。reference-plugins.ts）ので、
 *   今の渡し方では出ない見込み。出た時（利用者が自分で `--add-dir` を使う設定・claude の変更）のために検知を残している。
 */
export const SETUP_SCREENS: readonly { text: string; drops: number }[] = [
  { text: "Yes, I trust this folder", drops: 4 },
  { text: "Is this a directory you created or one you trust?", drops: 8 },
];
