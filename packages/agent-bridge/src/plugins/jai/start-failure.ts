/**
 * 起動の失敗の原因（cause）を決める 1 か所。文でなく、起きた場所・SDK の error の kind / code・渡した設定で先に分け、文を見るのは Project の鍵の error（SDK は code internal で投げる）だけにする
 * （path や設定の値に "auth" などの語が入っていても、原因が化けない）。
 * 実行子（session-child）が原因を決めて親へ渡し、親は原因 → 契約の code と、利用者に見せる文（設定の値を写さない決まった文）にする。
 */
import { createHash } from "node:crypto";
import type { RunErrorCode } from "../../runtime/errors.ts";

export type JaiStartCause =
  | "sdk_missing"
  | "sdk_broken"
  | "sdk_version"
  | "platform"
  | "addon"
  | "addon_arch"
  | "auth"
  | "auth_perm"
  | "auth_legacy"
  | "auth_config"
  | "auth_project"
  | "session"
  | "cwd"
  | "spawn"
  | "lost";

const CODE: Record<JaiStartCause, RunErrorCode> = {
  sdk_missing: "executable_missing",
  sdk_broken: "executable_missing",
  sdk_version: "unsupported_platform",
  platform: "unsupported_platform",
  addon: "executable_missing",
  addon_arch: "unsupported_platform",
  auth: "auth_missing",
  auth_perm: "auth_missing",
  auth_legacy: "auth_missing",
  auth_config: "auth_missing",
  auth_project: "auth_missing",
  session: "session_missing",
  cwd: "provider_error",
  spawn: "executable_missing",
  lost: "crashed",
};

/**
 * SDK を置く手順の在りか（repo の中の doc）。置けば直る理由の文（SDK が無い・版違い・壊れ）の末尾に付け、利用者・管理者が手順へ辿れるようにする。
 * 0.1.121 までの app は SDK を app の中に持っていたので、上げた後は置くまで JAI だけが使えない（docs/ops/release.md の 7 節）。
 */
export const JAI_SETUP_DOC = "docs/ops/jai-setup.md の 3 節";
const SETUP = `（手順は ${JAI_SETUP_DOC}）`;

/** 決まった文。在る物は SDK の文の代わりに出す（SDK の文は設定の値・path を写し得る）。無い物は元の文のまま。 */
const TEXT: Partial<Record<JaiStartCause, string>> = {
  sdk_broken: `置いてある JAI の SDK を読み込めません。管理者が SDK を置き直すと使えます${SETUP}`,
  addon_arch: "JAI の SDK の addon が、この OS・CPU 用の物ではありません",
  auth_config: "jai-tui の config.json を読めないか、形が崩れています。jai-tui で設定し直してください",
  auth_project:
    "JAI の project の指定を使えません。会話は project jai の Project の鍵だけで行います。project の指定を外すか、jai にしてください",
  sdk_missing: `JAI の SDK が置かれていません。管理者が SDK を置くと使えます${SETUP}`,
  sdk_version: `JAI の SDK の版が、この bantou の対応の版と違います。対応の版の SDK を置き直してください${SETUP}`,
  platform: "JAI は、この OS・CPU では使えません",
  addon: `JAI の SDK の addon を読み込めず、実行子を起こせません。SDK を置き直してください${SETUP}`,
  auth: "JAI の Project の鍵を使えません（未設定・空・空白や制御文字が入っている・project.json を読めないか JSON の形が崩れている）。JAI_PROJECT_API_KEY か、jai-tui の project.json（既定 ~/.config/jai-tui/project.json。{\"apiKey\": \"...\"} を所有者だけが読める権限で）を確かめてください",
  auth_perm:
    "jai-tui の project.json の権限が、所有者以外に読み書きを許しているため、JAI は Project の鍵を使いません。`chmod 600` で所有者だけが読み書きできる権限にしてください（既定の場所は ~/.config/jai-tui/project.json）",
  auth_legacy:
    "旧 jai-studio の設定の profile jai が production ではないため、JAI はその鍵を使いません。Project の鍵を JAI_PROJECT_API_KEY か、jai-tui の project.json に設定してください",
  session: "前の会話を JAI の SDK から再開できません。新しい会話で始めてください",
  lost: "JAI の実行子が、起動の途中で終わりました。もう一度試してください",
  cwd: "作業 dir がありません",
  spawn: "JAI の実行子の実行 file を起こせません",
};

/** 実行子が投げた物のうち、bantou の側で原因が分かっている物。 */
export class JaiStartError extends Error {
  readonly startCause: JaiStartCause;
  constructor(cause: JaiStartCause, message: string) {
    super(message);
    this.startCause = cause;
  }
}

/** 別の OS・CPU 用の native module を読んだ時の、OS の loader の文（macOS・Linux）。 */
const WRONG_ARCH = /incompatible architecture|wrong ELF class|Exec format error/i;
const NO_CREDENTIAL = /資格情報|credential|api key|userId|User not found/i;
/** Project の鍵の error のうち、直し方が違う物（SDK 0.2.0 の project_key.rs・legacy_profile.rs の文）。文そのものは写さない（path を含む）。 */
const KEY_PERMISSION = /chmod 600/;
const KEY_LEGACY_ENV = /production ではない/;

/** SDK の error（kind・code・message）と、渡した設定から原因を決める。分からなければ undefined（provider_error になる）。 */
export function jaiStartCauseOf(e: { kind?: string; code?: string; message?: string }, given: { project?: boolean; cwdMissing?: boolean } = {}): JaiStartCause | undefined {
  const message = e.message ?? "";
  if (e.kind === "spawn") return WRONG_ARCH.test(message) ? "addon_arch" : "addon";
  if (e.kind === "version" || e.code === "version") return "sdk_version";
  if (e.kind === "unsupported" || e.code === "unsupportedPlatform") return "platform";
  if (e.code === "resumeFailed") return "session";
  if (e.code === "invalidConfig") return given.cwdMissing ? "cwd" : given.project ? "auth_project" : undefined;
  if (e.kind === "exited") return "lost";
  if (!NO_CREDENTIAL.test(message)) return undefined;
  return KEY_PERMISSION.test(message) ? "auth_perm" : KEY_LEGACY_ENV.test(message) ? "auth_legacy" : "auth";
}

export const jaiStartCode = (cause: JaiStartCause | undefined): RunErrorCode => (cause ? CODE[cause] : "provider_error");
/** SDK の error の code のうち、そのまま名前として出してよい物（こちらで決めた語だけ。他は "error"）。 */
const KNOWN_NAMES: ReadonlySet<string> = new Set(["internal", "resumeFailed", "version", "spawn", "exited", "protocol", "invalidConfig", "unsupportedPlatform", "unsupported", "timeout", "not_sent", "busy", "error"]);
export const jaiSafeName = (x: string | undefined): string => (x !== undefined && KNOWN_NAMES.has(x) ? x : "error");
/** 実行子が決める、致命の失敗が起きた場所（こちらで決めた語だけ）。 */
export type JaiFatalAt = "query" | "command" | "input";
const FATAL_AT: ReadonlySet<string> = new Set(["query", "command", "input"]);
/**
 * 致命の失敗の診断（log 用の 1 行。Issue #191）。SDK・OS の文と、こちらが知らない kind / code の値そのものは出さない（path・設定の値・鍵を写し得る）。
 * 出す物: 既知の語（KNOWN_NAMES）はそのまま、知らない語は長さと sha256 の先頭 12 桁（SDK の code の一覧と照らして特定する為。元の値には戻せない）、
 *         起動の失敗と同じ分類（jaiStartCauseOf）の原因、文から決めた分類（auth・rate_limit・model・mcp・timeout・network・input・sdk）、HTTP の status の数、起きた場所、文の長さ。
 *         決まらない項目は unclassified / unknown / none と書く（決まらなかった事が log から分かる）。
 */
export function jaiFatalDiag(f: { kind?: string; code?: string; message?: string; cause?: string; at?: string }): string {
  const name = (x: string | undefined): string => {
    if (x === undefined) return "none";
    if (KNOWN_NAMES.has(x)) return x;
    return `other(len=${x.length},sha256=${createHash("sha256").update(x).digest("hex").slice(0, 12)})`;
  };
  const message = f.message ?? "";
  // 原因は許可した語（JaiStartCause）だけ。子が付けた値も、知らない語なら捨てて分類し直す。決まらなければ unclassified と明記する
  const cause = f.cause !== undefined && Object.hasOwn(CODE, f.cause) ? f.cause : (jaiStartCauseOf(f) ?? "unclassified");
  const status = HTTP_STATUS.exec(message)?.[1];
  const byText = FATAL_CLASS.find(([, re]) => re.test(message))?.[0];
  const cls = byText ?? (status === "401" || status === "403" ? "auth" : status === "429" ? "rate_limit" : "unclassified");
  const at = f.at !== undefined && FATAL_AT.has(f.at) ? f.at : "unknown";
  return `kind=${name(f.kind)} code=${name(f.code)} cause=${cause} class=${cls} http=${status ?? "none"} at=${at} message=len:${message.length}`;
}
/** 文に書かれた HTTP の status（3 桁の数だけを取る。前後の文は写さない）。 */
const HTTP_STATUS = /\b(?:status|http)[^0-9]{0,12}([1-5]\d\d)\b/i;
/** 起動後の失敗の文から決める分類（こちらで決めた語だけ。文は写さない）。上から順に、最初に当たった物。どれにも当たらなければ unclassified。 */
const FATAL_CLASS: ReadonlyArray<readonly [string, RegExp]> = [
  ["auth", /資格情報|credential|api[ _-]?key|unauthori[sz]ed|forbidden|authenticat|permission denied|User not found|userId/i],
  ["rate_limit", /rate.?limit|too many requests|quota|overloaded/i],
  ["model", /model/i],
  ["mcp", /\bmcp\b/i],
  ["timeout", /timed? ?out|ETIMEDOUT|deadline/i],
  ["network", /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|socket|network|connect|dns|tls|certificate|fetch failed/i],
  ["input", /invalid|malformed|parse|JSON|schema|too large/i],
  ["sdk", /addon|native|panic|napi/i],
];
/** 原因が決まらない時の、名前ごとの決まった文（SDK・OS の文は使わない）。 */
const BY_NAME: Record<string, string> = {
  protocol: "JAI の子 process の出力を読めませんでした",
  exited: "JAI の実行子が、起動の途中で終わりました。もう一度試してください",
  version: "JAI の SDK の版が、この bantou の対応の版と違います。対応の版の SDK を置き直してください",
  resumeFailed: "前の会話を JAI の SDK から再開できません。新しい会話で始めてください",
  spawn: "JAI の実行子を起こせません。SDK を置き直してください",
};
export const jaiStartTextByName = (name: string): string => BY_NAME[name] ?? "JAI の起動中に内部の error が起きました。設定と SDK を確かめ、もう一度試してください";
export const jaiStartText = (cause: JaiStartCause | undefined): string | undefined => (cause ? TEXT[cause] : undefined);
