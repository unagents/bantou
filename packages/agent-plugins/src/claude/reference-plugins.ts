import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
/** log の関数（center の Logger と同じ形）。 */
type Logger = (msg: string) => void;

/** 置き場の dir の名前（center の状態 dir の下）。 */
export const REFERENCE_PLUGINS_DIR = "reference-plugins";

/** 参照フォルダの `.claude` のうち plugin として渡す物。hooks と settings は渡さない。 */
const PARTS = ["skills", "commands", "agents"] as const;

/**
 * plugin の名前の頭。`--plugin-dir` の plugin は、同じ名前の install 済みの plugin を黙って置き換える（claude 2.1.337 で実測）ので、
 * フォルダの名前をそのまま使わない（フォルダ `docs` が利用者の plugin `docs` を消さない）。
 */
const NAME_PREFIX = "ref";

/** フォルダの名前から採る長さ（文字）。plugin の名前は dir の名前にもなる（255 byte まで）。 */
const NAME_MAX_CHARS = 48;

/** 置き場を入れ替える時、別の process の入れ替えと重なった時のやり直しの回数（間は乱数で散らす）。 */
const SWAP_TRIES = 50;

/** やり直しの前に待つ長さ（ミリ秒）の上限。回ごとに倍にして、この値で止める。 */
const SWAP_WAIT_MAX_MS = 40;

/** plugin の名前に使わない文字（claude は `@` `:` 空白・path の区切り・見えない文字を拒む）。 */
const NOT_NAME = /[^\p{L}\p{N}\p{M}._-]|\p{Default_Ignorable_Code_Point}/gu;

/**
 * 参照フォルダごとの plugin の名前（folders と同じ順）。`ref-<フォルダの名前>`。使えない文字は `-` にする。
 * 名前が空になる時（`ref-1`）と、前のフォルダと重なる時（`ref-docs-2`）は番号を付ける。大文字と小文字だけの違いも重なりとする（dir の名前になるため）。
 */
export function referencePluginNames(folders: string[]): string[] {
  const used = new Set<string>();
  return folders.map((f) => {
    const base = [...basename(f).normalize("NFC").replace(NOT_NAME, "-")].slice(0, NAME_MAX_CHARS).join("").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "");
    const stem = base ? `${NAME_PREFIX}-${base}` : NAME_PREFIX;
    let name = base ? stem : `${stem}-1`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem}-${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

export interface ReferencePluginDirs {
  /** その session の置き場。skill が自分の dir の file を読めるように additionalDirectories に入れる。plugin が無い時は null。 */
  dir: string | null;
  /** `--plugin-dir` に 1 つずつ渡す dir。 */
  pluginDirs: string[];
}

export interface ReferencePlugins {
  /** 起動の前に、その session の置き場を作り直す。作れない時は投げずに log に理由を残し、plugin 無しを返す。 */
  sync(session: string, folders: string[]): ReferencePluginDirs;
  /** 今の置き場をそのまま返す（作り直さず、参照フォルダにも触らない。遅い mount で center を止めない為、一時チャットが使う）。投げない。 */
  current(session: string, folders: string[]): ReferencePluginDirs;
  /** その session の置き場を片付ける（session を外した時）。投げない。 */
  remove(session: string): void;
}

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** symlink をたどらずに見る。無ければ undefined。 */
const lstat = (p: string): Stats | undefined => lstatSync(p, { throwIfNoEntry: false });

const sleepMs = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

interface PlannedPlugin {
  name: string;
  folder: string;
  parts: readonly (typeof PARTS)[number][];
}

const pluginJson = (name: string): string => `${JSON.stringify({ name })}\n`;

/** dir が、plugins から作る形と同じ中身か（余分な物が無い事も含む）。読めない・途中で消えた時は false。 */
function matches(dir: string, plugins: PlannedPlugin[]): boolean {
  try {
    if (!lstat(dir)?.isDirectory()) return false;
    if (readdirSync(dir).sort().join("\0") !== plugins.map((p) => p.name).sort().join("\0")) return false;
    return plugins.every((p) => {
      const plugin = join(dir, p.name);
      if (readdirSync(plugin).sort().join("\0") !== [".claude-plugin", ...p.parts].sort().join("\0")) return false;
      if (readdirSync(join(plugin, ".claude-plugin")).join("\0") !== "plugin.json") return false;
      if (readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8") !== pluginJson(p.name)) return false;
      return p.parts.every((part) => lstat(join(plugin, part))?.isSymbolicLink() && readlinkSync(join(plugin, part)) === join(p.folder, ".claude", part));
    });
  } catch {
    return false;
  }
}

/**
 * 置き場を消す。消すのは center が作る形の物（symlink・plugin.json・空になった dir）だけで、symlink の先には触らない。
 * 他の物が在れば、その dir は残り、rmdir が投げる（ENOTEMPTY）。
 */
function removeOwned(dir: string): void {
  if (!lstat(dir)?.isDirectory()) throw new Error("dir ではない");
  for (const name of readdirSync(dir)) {
    const plugin = join(dir, name);
    if (!lstat(plugin)?.isDirectory()) continue;
    for (const part of PARTS) if (lstat(join(plugin, part))?.isSymbolicLink()) unlinkSync(join(plugin, part));
    const meta = join(plugin, ".claude-plugin");
    if (lstat(meta)?.isDirectory()) {
      if (lstat(join(meta, "plugin.json"))?.isFile()) unlinkSync(join(meta, "plugin.json"));
      rmdirSync(meta);
    }
    rmdirSync(plugin);
  }
  rmdirSync(dir);
}

/**
 * 参照フォルダの skill・command・agent を claude に渡すための、薄い plugin の置き場。
 * `permissions.additionalDirectories` は file の読み書きだけで skill を読み込まず、`--add-dir` は起動のたびに信頼の確認で止まるため。
 *
 *   <root>/<session>/<plugin の名前>/.claude-plugin/plugin.json
 *   <root>/<session>/<plugin の名前>/{skills,commands,agents} -> <参照フォルダ>/.claude/{skills,commands,agents}
 *
 * `<root>/<session>` は claude が書ける場所になるので、他の物を置かない。作りかけ（`.new-*`）と外した物（`.old-*`）は root の直下に置く
 * （session の名前は英数字と _ - だけなので重ならない）。参照フォルダと session のフォルダには何も書かない。
 */
export function createReferencePlugins(root: string, log: Logger): ReferencePlugins {
  // 大文字と小文字を分けない file system で、`A` と `a` の session が同じ置き場にならないようにする（`+` は session の名前に使えない）
  const dirOf = (session: string): string => join(root, session.replace(/[A-Z]/g, (c) => `+${c.toLowerCase()}`));

  /** 今の置き場を名前を変えて外してから消す。無ければ何もしない。消し切れない物は残して log に出す。 */
  const retire = (dir: string): void => {
    const old = join(root, `.old-${randomUUID()}`);
    try {
      renameSync(dir, old);
    } catch (err) {
      if (codeOf(err) === "ENOENT") return;
      throw err;
    }
    try {
      removeOwned(old);
    } catch (err) {
      log(`参照フォルダの plugin の古い置き場を消し切れない（center が作った物でない file は消さない）: ${old} ${(err as Error).message}`);
    }
  };

  const build = (session: string, folders: string[]): ReferencePluginDirs => {
    const dir = dirOf(session);
    const names = referencePluginNames(folders);
    const plugins = folders.flatMap((f, i) => {
      const parts = PARTS.filter((p) => isDir(join(f, ".claude", p)));
      return parts.length ? [{ name: names[i], folder: f, parts }] : [];
    });
    if (!plugins.length) {
      retire(dir);
      return { dir: null, pluginDirs: [] };
    }
    const result = { dir, pluginDirs: plugins.map((p) => join(dir, p.name)) };
    // 中身が同じなら置き直さない（動いている claude の足元を入れ替えず、別の process とも重ならない）
    if (matches(dir, plugins)) return result;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const tmp = mkdtempSync(join(root, ".new-"));
    try {
      for (const p of plugins) {
        const plugin = join(tmp, p.name);
        mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
        // skills などの場所は書かない（書くと claude が plugin の外への symlink として error にする）
        writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), pluginJson(p.name));
        for (const part of p.parts) symlinkSync(join(p.folder, ".claude", part), join(plugin, part), "dir");
      }
      for (let i = 1; ; i++) {
        retire(dir);
        try {
          renameSync(tmp, dir);
          break;
        } catch (err) {
          // 外してから置くまでの間に、別の process が置いた。同じ中身ならそれを使う（外し合いを続けない）。違えば、間を乱数で散らしてやり直す
          if (codeOf(err) !== "ENOTEMPTY" && codeOf(err) !== "EEXIST") throw err;
          if (matches(dir, plugins)) {
            removeOwned(tmp);
            break;
          }
          if (i >= SWAP_TRIES) throw err;
          sleepMs(Math.random() * Math.min(SWAP_WAIT_MAX_MS, 2 ** i));
        }
      }
    } catch (err) {
      try {
        removeOwned(tmp);
      } catch {
        // 元の error を伝える
      }
      throw err;
    }
    return result;
  };

  return {
    sync: (session, folders) => {
      try {
        return build(session, folders);
      } catch (err) {
        log(`参照フォルダの plugin の置き場を作れない（skill・command・agent 無しで起動）: project=${session} ${(err as Error).message}`);
        return { dir: null, pluginDirs: [] };
      }
    },
    current: (session, folders) => {
      const dir = dirOf(session);
      const pluginDirs = referencePluginNames(folders).map((n) => join(dir, n)).filter((d) => lstat(join(d, ".claude-plugin", "plugin.json"))?.isFile());
      return pluginDirs.length ? { dir, pluginDirs } : { dir: null, pluginDirs: [] };
    },
    remove: (session) => {
      try {
        retire(dirOf(session));
      } catch (err) {
        log(`参照フォルダの plugin の置き場を片付けられない: project=${session} ${(err as Error).message}`);
      }
    },
  };
}
