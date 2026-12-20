import { constants } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** 書込ごとに違う tmp 名にする（同じ pid の同時 save が互いの tmp を rename して ENOENT になるのを防ぐ）。 */
let tmpSeq = 0;

/** 少し待てば読める失敗（開ける file の数の上限・使用中など）。権限・壊れた中身は入れない（待っても変わらない）。 */
const TRANSIENT_READ = new Set(["EMFILE", "ENFILE", "EBUSY", "EAGAIN", "EINTR", "EIO", "ENOMEM"]);
export const isTransientRead = (e: unknown): boolean => TRANSIENT_READ.has(String((e as NodeJS.ErrnoException | null)?.code));
/** 読み直すまでの間（ms）。 */
export const READ_RETRY_WAITS: readonly number[] = [50, 100, 200, 400, 800];
/** 中身の無い file の文の続き（利用者が直し方を選べるように）。 */
export const EMPTY_FILE_HINT = "空（0 byte）。戻せる控えが無ければ、この file を消して center を起動し直すと、空の一覧から始まる";

/** center の状態ファイル（JSON 配列）。壊れた・無いファイルは空として読み、書込は tmp + rename。 */
export interface JsonListStore<T> {
  load(): Promise<T[]>;
  /** load と同じだが、在るのに読めない・壊れている時は、空にせず投げる（空の一覧で上書きしない為。無い file は空）。一時的な失敗は、短い間をおいて数回読み直してから投げる。 */
  loadStrict?(): Promise<T[]>;
  /** items が関数なら、書く直前（tmp を書く前）に呼んで中身を決める（呼ぶ前に外から書かれた変更を取り込み直せる）。lazy = 関数を受ける。 */
  save(items: T[] | (() => T[])): Promise<void>;
  readonly lazy?: boolean;
}

/** 読み方の差し替え（test 用）。waits = 読み直すまでの間。 */
export interface StrictRead { waits?: readonly number[]; readFile?: (path: string) => Promise<string> }

/** file を読んで JSON として返す。無い file は undefined。在るのに読めない・空・壊れている時は投げる（一時的な失敗は読み直してから）。 */
async function readStrict(path: string, log: (m: string) => void, o: StrictRead, emptyHint: string): Promise<{ value: unknown } | undefined> {
  const read = o.readFile ?? ((p: string) => readFile(p, "utf8"));
  const waits = [...(o.waits ?? READ_RETRY_WAITS)];
  let raw: string | undefined;
  while (raw === undefined) {
    try {
      raw = await read(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      const wait = isTransientRead(e) ? waits.shift() : undefined;
      if (wait === undefined) throw new Error(`状態ファイルを読めない: ${path} ${(e as Error).message}`);
      log(`状態ファイルを今は読めない（${wait} ms 後に読み直す）: ${path} ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  if (raw.trim() === "") throw new Error(`状態ファイルが${emptyHint}: ${path}`);
  try {
    return { value: JSON.parse(raw) as unknown };
  } catch (e) {
    throw new Error(`状態ファイルが JSON として不正: ${path} ${(e as Error).message}`);
  }
}

export function createJsonListStore<T>(path: string, log: (m: string) => void, o: StrictRead = {}): JsonListStore<T> {
  return {
    lazy: true,
    async loadStrict() {
      const r = await readStrict(path, log, o, EMPTY_FILE_HINT);
      if (!r) return [];
      if (!Array.isArray(r.value)) throw new Error(`状態ファイルが配列でない: ${path}`);
      return r.value as T[];
    },
    async load() {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        log(`状態ファイルを読めない（空として扱う）: ${path} ${(e as Error).message}`);
        return [];
      }
      try {
        const v: unknown = JSON.parse(raw);
        if (Array.isArray(v)) return v as T[];
        log(`状態ファイルが配列でない（空として扱う）: ${path}`);
      } catch (e) {
        log(`状態ファイルが JSON として不正（空として扱う）: ${path} ${(e as Error).message}`);
      }
      return [];
    },
    async save(items) {
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
      const body = `${JSON.stringify(typeof items === "function" ? items() : items, null, 2)}\n`;
      await writeFile(tmp, body, { mode: 0o600 });
      await rename(tmp, path);
    },
  };
}

/** center の設定ファイル（JSON object 1 つ）。壊れた・無いファイルは {} として読み、書込は tmp + rename。 */
export interface JsonObjectStore<T extends object> {
  load(): Promise<T | undefined>;
  /** load と同じだが、在るのに読めない・壊れている時は、「無い」にせず投げる（読めなかった設定を上書きしない為）。一時的な失敗は、短い間をおいて数回読み直してから投げる。 */
  loadStrict?(): Promise<T | undefined>;
  save(value: T): Promise<void>;
}

export function createJsonObjectStore<T extends object>(path: string, log: (m: string) => void, o: StrictRead = {}): JsonObjectStore<T> {
  return {
    async loadStrict() {
      const r = await readStrict(path, log, o, "空（0 byte）。戻せる控えが無ければ、この file を消して center を起動し直すと、設定の無い形から始まる");
      if (!r) return undefined;
      if (typeof r.value !== "object" || r.value === null || Array.isArray(r.value)) throw new Error(`設定ファイルが object でない: ${path}`);
      return r.value as T;
    },
    async load() {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        log(`設定ファイルを読めない（無いとして扱う）: ${path} ${(e as Error).message}`);
        return undefined;
      }
      try {
        const v: unknown = JSON.parse(raw);
        if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as T;
        log(`設定ファイルが object でない（無いとして扱う）: ${path}`);
      } catch (e) {
        log(`設定ファイルが JSON として不正（無いとして扱う）: ${path} ${(e as Error).message}`);
      }
      return undefined;
    },
    async save(value) {
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
      await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, path);
    },
  };
}

/**
 * 状態ファイルの退避（path を `<path><suffix>` へコピー）。退避先が既にあれば上書きしない（最初の退避を守る = 何度呼んでも冪等）。
 * 元のファイルが無ければ何もしない。コピーに失敗したら投げる（呼び出し側が続行するか決める）。コピーしたら true。
 */
export async function backupFileOnce(path: string, suffix: string): Promise<boolean> {
  try {
    await copyFile(path, `${path}${suffix}`, constants.COPYFILE_EXCL);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EEXIST") return false;
    throw e;
  }
}
