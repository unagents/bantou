/**
 * 一時チャットに渡す参照フォルダの plugin（`--plugin-dir`）の写し。
 * claude は initialize に答える前に、plugin の SKILL.md などを全部読む。中身は参照フォルダへの symlink で、network の mount（NFS・FUSE）に在ると
 * 読むだけで数十秒止まり、一時チャットが開けない（実測: 0.1 秒の日も 30 秒を超える日も在る）。SIGTERM でも止まらない。
 * そこで、別の process が state dir の下へ本文（*.md と plugin.json）を写し、claude には写しを渡す。center と claude は mount に触らない。
 * - 待つのは waitMs まで。間に合わなければ前の写し、それも無ければその plugin 無しで開く。写しは裏で続け、次に開く時に使う。
 * - 写しは壁（temp-sandbox.ts）の外の state dir に在り、一時チャットからは書けない。main は元の plugin のままで、写しを読まない。
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** state dir の下の写しの置き場（<session の置き場の名前>/<plugin の名前>）。 */
export const TEMP_REFS_DIRNAME = "temp-chat-refs";
/** 開く時に写しを待つ上限。 */
export const REFS_WAIT_MS = 3000;
/** 写しの process を諦めて止めるまで。 */
export const REFS_GIVE_UP_MS = 120_000;

/** $1 の plugin から、1 MiB までの *.md と plugin.json を $2 へ写す（symlink の先を読む）。 */
const COPY = `cd "$1" && D="$2" && export D && exec find -L . \\( -name node_modules -o -name .git \\) -prune -o -type f \\( -name '*.md' -o -name plugin.json \\) -size -2049 -exec sh -c 'for f; do mkdir -p "$D/\${f%/*}" && cat "$f" > "$D/$f" || exit 1; done' sh {} +`;

export interface PreparedRefs {
  /** 元の `--plugin-dir` → 渡す写し（undefined = 渡さない） */
  map: Map<string, string | undefined>;
  /** 間に合わず、前の写しを渡す物・外した物の plugin の名前 */
  stale: string[];
  dropped: string[];
}

export interface TempRefs {
  /** waitMs: この呼び出しだけの待つ上限（無ければ作る時の waitMs）。 */
  prepare(pluginDirs: readonly string[], waitMs?: number): Promise<PreparedRefs>;
  /** center の起動の時: 消えた session の写しと作りかけを消し、今在る plugin を裏で写しておく。 */
  warm(pluginsRoot: string): Promise<PreparedRefs>;
}

export function createTempRefs(o: { stateDir: string; log?: (m: string) => void; waitMs?: number; giveUpMs?: number; /** test 用 */ sh?: string }): TempRefs {
  const log = o.log ?? (() => {});
  const root = join(o.stateDir, TEMP_REFS_DIRNAME);
  const running = new Map<string, Promise<boolean>>(); // 写し先 → 写している物（止まった mount に process を重ねない）
  const destOf = (src: string): string => join(root, basename(dirname(src)), basename(src));

  const copy = (src: string, dest: string): Promise<boolean> => {
    const cur = running.get(dest);
    if (cur) return cur;
    const p = new Promise<boolean>((done) => {
      const tmp = join(root, `.new-${randomUUID()}`);
      const t0 = Date.now();
      const end = (why?: string): void => {
        clearTimeout(timer);
        running.delete(dest);
        let ok = why === undefined;
        try {
          if (ok) {
            mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
            const old = join(root, `.old-${randomUUID()}`);
            if (existsSync(dest)) renameSync(dest, old);
            renameSync(tmp, dest);
            rmSync(old, { recursive: true, force: true });
          }
        } catch (e) {
          ok = false;
          why = (e as Error).message;
        }
        rmSync(tmp, { recursive: true, force: true });
        const ms = Date.now() - t0;
        if (!ok) log(`一時チャットの参照フォルダを写せない: ${basename(src)} ${why}`);
        else if (ms > (o.waitMs ?? REFS_WAIT_MS)) log(`一時チャットの参照フォルダを写した（遅い）: ${basename(src)} ${(ms / 1000).toFixed(1)}s`);
        done(ok);
      };
      let timer: NodeJS.Timeout | undefined;
      try {
        mkdirSync(tmp, { recursive: true, mode: 0o700 });
        const c = spawn(o.sh ?? "/bin/sh", ["-c", COPY, "sh", src, tmp], { stdio: "ignore", detached: true, env: { PATH: "/usr/bin:/bin" } });
        c.unref();
        timer = setTimeout(() => {
          try {
            if (c.pid) process.kill(-c.pid, "SIGKILL");
          } catch {
            /* もう居ない */
          }
          end(`${(o.giveUpMs ?? REFS_GIVE_UP_MS) / 1000} 秒で終わらない`);
        }, o.giveUpMs ?? REFS_GIVE_UP_MS);
        timer.unref();
        let over = false;
        const once = (why?: string): void => {
          if (over || running.get(dest) !== p) return;
          over = true;
          end(why);
        };
        c.on("error", (e) => once(e.message));
        // 一部が読めない（exit が 0 でない）時も、plugin.json まで写せていれば使う
        c.on("exit", (code, sig) => once(code === 0 || (sig === null && existsSync(join(tmp, ".claude-plugin", "plugin.json"))) ? undefined : `exit ${code ?? sig}`));
      } catch (e) {
        setImmediate(() => end((e as Error).message));
      }
    });
    running.set(dest, p);
    return p;
  };

  const prepare = async (pluginDirs: readonly string[], waitMs = o.waitMs ?? REFS_WAIT_MS): Promise<PreparedRefs> => {
    const out: PreparedRefs = { map: new Map(), stale: [], dropped: [] };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), waitMs)));
    await Promise.all(
      pluginDirs.map(async (src) => {
        const dest = destOf(src);
        const fresh = await Promise.race([copy(src, dest), late]);
        const has = fresh || existsSync(join(dest, ".claude-plugin", "plugin.json"));
        out.map.set(src, has ? dest : undefined);
        if (!has) out.dropped.push(basename(src));
        else if (!fresh) out.stale.push(basename(src));
      }),
    );
    clearTimeout(timer);
    return out;
  };

  const ls = (d: string): string[] => {
    try {
      return readdirSync(d);
    } catch {
      return [];
    }
  };
  return {
    prepare: (dirs, waitMs) => prepare(dirs, waitMs),
    warm(pluginsRoot) {
      for (const n of ls(root)) if (n.startsWith(".") || !existsSync(join(pluginsRoot, n))) rmSync(join(root, n), { recursive: true, force: true });
      const dirs = ls(pluginsRoot).filter((n) => !n.startsWith(".")).flatMap((n) => ls(join(pluginsRoot, n)).map((p) => join(pluginsRoot, n, p)));
      return prepare(dirs.filter((d) => existsSync(join(d, ".claude-plugin", "plugin.json"))));
    },
  };
}

/** 引数の `--plugin-dir` の値。 */
export const pluginDirsOf = (args: readonly string[]): string[] => args.flatMap((a, i) => (a === "--plugin-dir" && args[i + 1] !== undefined ? [args[i + 1]!] : []));

/** `--plugin-dir` を写しに替える。写しの無い物は外す。 */
export function withPluginCopies(args: readonly string[], map: PreparedRefs["map"]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--plugin-dir" || args[i + 1] === undefined) {
      out.push(args[i]!);
      continue;
    }
    const to = map.get(args[++i]!);
    if (to !== undefined) out.push("--plugin-dir", to);
  }
  return out;
}
