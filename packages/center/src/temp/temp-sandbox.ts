/**
 * 一時チャットの 2 枚目の壁（macOS だけ）。claude の process 全体を /usr/bin/sandbox-exec で包み、判定（bash-policy）が誤っても OS が書き込みを止める。
 * 中に入る物: claude・Bash の道具・sub agent・hook・stdio の MCP（どれも claude の子）。sandbox-exec は同じ pid のまま claude に替わる（停止・孤児掃除は今までどおり）。
 * 形: 既定は許し、file-write* は全部止めて要る所だけ許す。読み取りと network は止めない（ssh・curl の GET・git の読み取りが要る）。
 * 許す所は実測で決めた（docs/design/temp-chat.md の「OS の壁」）。増やす時は、そこへ書かれた物を**ほかの session が読んで動く**事が無いかを先に見る。
 * - temp-sandbox は macOS だけ。ほかの OS は判定だけで動かす（sandboxSupported が false）。macOS で sandbox-exec が使えない時は開かない（素通しにしない）。
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** state dir の下の、一時チャットごとの TMPDIR の親。 */
export const TEMP_TMP_DIRNAME = "temp-chat-tmp";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const sandboxSupported = (platform: string = process.platform): boolean => platform === "darwin";

export interface SandboxPaths {
  /** 一時チャット専用の TMPDIR（中は全部書ける） */
  tmpDir: string;
  /** claude の設定 dir（~/.claude か CLAUDE_CONFIG_DIR） */
  claudeConfigDir: string;
  /** center が決めた claude の session id（UUID） */
  claudeSessionId: string;
}

/** 在る所まで symlink を解く（sandbox は解いた後の path で見る。/var → /private/var など）。 */
export function realPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const up = dirname(abs);
    return up === abs ? abs : join(realPath(up), basename(abs));
  }
}

/** SBPL の文字列。制御文字・改行の入った path は受けない（profile を壊さない）。 */
function str(s: string): string {
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error("path に使えない文字がある");
  return `"${s.replace(/[\\"]/g, "\\$&")}"`;
}
const reEsc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** sandbox の profile（純関数。path は解いた後の物を渡す）。 */
export function sandboxProfile(p: SandboxPaths): string {
  if (!UUID.test(p.claudeSessionId)) throw new Error("claude の session id が UUID でない");
  for (const d of [p.tmpDir, p.claudeConfigDir]) if (!d.startsWith("/") || d === "/" || /(^|\/)\.\.?(\/|$)/.test(d)) throw new Error("sandbox の path が絶対 path でない");
  const id = p.claudeSessionId.toLowerCase();
  const cfg = p.claudeConfigDir.replace(/\/+$/, "");
  // 作ってすぐ消す一時 file。普通の file だけ（symlink・dir は作れない）で、名前の形を絞る
  const scratch = (re: string): string => `(allow file-write-create file-write-data file-write-unlink (require-all (vnode-type REGULAR-FILE) (regex ${str(re)})))`;
  return [
    "(version 1)",
    "(allow default)",
    // ---- file: 全部止めて、要る所だけ許す。hard link は「許した所に、外の file の別名を作る」道なので、別に止める
    "(deny file-write* file-link file-mount file-unmount file-chroot)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (subpath "/dev/fd"))',
    `(allow file-write* (subpath ${str(p.tmpDir)}))`,
    `(allow file-link (subpath ${str(p.tmpDir)}))`, // 中どうしだけ（npm の cache）。外の file への hard link は、元の側で止まる
    // この会話の id の dir だけ（Bash の env・大きい出力の置き場。閉じる時に temp-files.ts が消す）
    `(allow file-write* (subpath ${str(`${cfg}/session-env/${id}`)}))`,
    `(allow file-write* (regex ${str(`^${reEsc(cfg)}/projects/[^/]+/${id}(/|$)`)}))`,
    // TMPDIR を見ずに /tmp へ書く、OS の道具の一時 file: bash 3.2（/bin/sh・man・brew も）の here-document と、diff <(…) <(…)。
    // 1 行目は bash が「書ける dir か」を見る為（dir そのものへの write-data なので、中の file は書けない）
    '(allow file-write-data (literal "/private/tmp"))',
    scratch("^/private/tmp/(sh-thd-[0-9]+|diff\\.[A-Za-z0-9]+)$"),
    // ---- ほかの process: signal は自分の sandbox の中だけ。task port（中身の書き換え）・launchd への登録・app を開く・Apple Events・設定の書き込みを止める
    "(deny signal)",
    "(allow signal (target self) (target same-sandbox))",
    "(deny process-info-setcontrol process-info-dirtycontrol)",
    "(allow process-info-setcontrol process-info-dirtycontrol (target self))",
    "(deny mach-priv-task-port mach-priv-host-port)",
    "(deny job-creation lsopen appleevent-send authorization-right-obtain user-preference-write)",
    // ---- system を変える側
    "(deny system-acct system-audit system-automount system-fsctl system-kext-load system-kext-unload system-nfssvc system-privilege system-reboot system-set-time system-suspend-resume system-swap)",
    "(deny nvram-set nvram-delete iokit-set-properties)",
    // sandbox の中では setuid の binary を起こせない。状況確認に要り、file を書く・command を走らせる道の無い物だけ外で走らせる（crontab・at は書けるので入れない）
    '(allow process-exec (literal "/bin/ps") (literal "/usr/bin/top") (literal "/usr/sbin/traceroute") (literal "/usr/sbin/traceroute6") (with no-sandbox))',
    "",
  ].join("\n");
}

/** 中の command に渡す env。一時 file の置き場を TMPDIR へ向け、書けない所へ書こうとする物を黙らせる。 */
export function sandboxEnv(tmpDir: string): Record<string, string> {
  return {
    TMPDIR: `${tmpDir}/`,
    TMP: tmpDir,
    TEMP: tmpDir,
    TMPPREFIX: `${tmpDir}/zsh`, // zsh の here-document・=(…)
    CLAUDE_CODE_TMPDIR: tmpDir,
    GIT_OPTIONAL_LOCKS: "0", // git status の index の更新（書けない index.lock を作りに行かない）
    npm_config_cache: `${tmpDir}/npm`, // npm view・npx（利用者の stdio の MCP）が ~/.npm に書けずに失敗する
    LESSHISTFILE: "-",
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

/** 壁の中で、答えが黙って変わる・動かない command の案内（system の指示の終わりに足す）。 */
export const SANDBOX_NOTE = "この Mac では、OS が file への書き込みを止めている。`launchctl list` は空になる（登録が無いのではない）ので `launchctl print gui/$(id -u)` を使う。`crontab -l`・`atq` は使えない。書けない（Operation not permitted）と出たら、別の書き方を試さず main に頼む。";

/** 一時チャットの TMPDIR の path（<stateDir>/temp-chat-tmp/<id>）。 */
export const tempTmpDir = (stateDir: string, claudeSessionId: string): string => join(stateDir, TEMP_TMP_DIRNAME, claudeSessionId);

/** TMPDIR を 700 で作る。在る物（前の残り・symlink）は使わない。戻り値は symlink を解いた path。 */
export function makeTempTmpDir(stateDir: string, claudeSessionId: string): string {
  if (!UUID.test(claudeSessionId)) throw new Error("claude の session id が UUID でない");
  const parent = join(stateDir, TEMP_TMP_DIRNAME);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!lstatSync(parent).isDirectory()) throw new Error("一時 dir の親が dir でない");
  const d = tempTmpDir(stateDir, claudeSessionId);
  mkdirSync(d, { mode: 0o700 }); // 在れば EEXIST で失敗する
  return realpathSync(d);
}

/** TMPDIR を消す（id が UUID の形の時だけ。symlink の先には触らない）。消したら true。失敗しても例外は投げない。 */
export function removeTempTmpDir(stateDir: string, claudeSessionId: string): boolean {
  if (!UUID.test(claudeSessionId)) return false;
  const d = tempTmpDir(stateDir, claudeSessionId);
  try {
    if (!lstatSync(join(stateDir, TEMP_TMP_DIRNAME)).isDirectory()) return false;
    const st = lstatSync(d);
    if (st.isSymbolicLink()) unlinkSync(d); // 中から symlink に替えられていても、先は触らず link だけ消す
    if (!st.isDirectory()) return st.isSymbolicLink();
    rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    return true;
  } catch {
    return false;
  }
}

/** 残っている TMPDIR を全部消す（center の起動の時だけ呼ぶ。その時に生きている一時チャットは無い）。消した数。 */
export function sweepTempTmpDirs(stateDir: string): number {
  try {
    return readdirSync(join(stateDir, TEMP_TMP_DIRNAME)).filter((n) => removeTempTmpDir(stateDir, n)).length;
  } catch {
    return 0; // まだ無い
  }
}

/** claude の設定 dir を、起こす claude の env から決める（CLAUDE_CONFIG_DIR → HOME → center の home）。 */
export const claudeConfigDirFor = (env: NodeJS.ProcessEnv): string => env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");

export interface SandboxWrap {
  command: string;
  /** claude の引数の前に足す物（-p <profile> <claude>）。 */
  prefixArgs: string[];
}
/** claude の起動を sandbox-exec で包む形（純関数）。claude の引数はこの後ろに続ける。 */
export const wrapInSandbox = (profile: string, command: string, sandboxExec: string = SANDBOX_EXEC): SandboxWrap => ({ command: sandboxExec, prefixArgs: ["-p", profile, command] });

/** --settings の env にも同じ値を固定する（利用者の settings.json の env が TMPDIR などを外へ向けない）。--settings が無い・JSON でなければそのまま。 */
export function pinSettingsEnv(args: string[], env: Record<string, string>): string[] {
  const i = args.indexOf("--settings");
  if (i < 0 || args[i + 1] === undefined) return args;
  try {
    const s = JSON.parse(args[i + 1]) as Record<string, unknown>;
    const cur = typeof s.env === "object" && s.env !== null && !Array.isArray(s.env) ? (s.env as Record<string, unknown>) : {};
    const out = [...args];
    out[i + 1] = JSON.stringify({ ...s, env: { ...cur, ...env } });
    return out;
  } catch {
    return args;
  }
}

/** `log show` の出力から、壁の拒否を「操作 path」にして重なりを除く（純関数）。 */
export function parseDenials(out: string): string[] {
  const seen = new Set<string>();
  for (const m of out.matchAll(/Sandbox: [^\n]*?\(\d+\) deny\(\d+\) ([^\n]+)/g)) if (!m[1]!.includes("/dev/dtracehelper")) seen.add(m[1]!.trim().slice(0, 200));
  return [...seen];
}
/** pid が直近の 1 分に受けた壁の拒否（起動の失敗の理由を探す手がかり。claude は普段も幾つか拒まれるので、原因とは限らない）。取れなければ空。 */
export function recentDenials(pid: number, timeoutMs = 20_000): Promise<string[]> {
  return new Promise((r) => {
    execFile("/usr/bin/log", ["show", "--last", "1m", "--style", "compact", "--predicate", `sender == "Sandbox" AND eventMessage CONTAINS "(${pid}) deny"`], { timeout: timeoutMs, maxBuffer: 4 << 20 }, (_e, out) => r(parseDenials(String(out ?? ""))));
  });
}

/**
 * 開く前の確かめ。同じ profile で、外（TMPDIR の親）に書けず、TMPDIR に書ける事を見る。
 * 使えない時は理由を返す（sandbox-exec が無い・profile が通らない・壁が効いていない）。使えるなら undefined。
 */
export function checkSandbox(profile: string, tmpDir: string, sandboxExec: string = SANDBOX_EXEC, timeoutMs = 10_000): Promise<string | undefined> {
  const outside = `${tmpDir}.probe`;
  const script = 'if (: > "$1") 2>/dev/null; then exit 3; fi; (: > "$2") 2>/dev/null || exit 4; /bin/rm -f "$2"; exit 0';
  return new Promise((r) => {
    if (!existsSync(sandboxExec)) return r(`sandbox-exec が無い: ${sandboxExec}`);
    execFile(sandboxExec, ["-p", profile, "/bin/sh", "-c", script, "sh", outside, join(tmpDir, ".probe")], { timeout: timeoutMs, env: { PATH: "/usr/bin:/bin" } }, (err) => {
      if (!err) return r(undefined);
      const code = (err as { code?: unknown }).code;
      if (code === 3) {
        rmSync(outside, { force: true });
        return r("書き込みを止める壁（sandbox）が効いていない");
      }
      if (code === 4) return r("一時 dir に書けない（sandbox）");
      return r(`sandbox を用意できない（${typeof code === "number" || typeof code === "string" ? code : "時間切れ"}）`);
    });
  });
}
