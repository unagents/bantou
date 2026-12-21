/**
 * 起動の失敗の原因（cause）を決める 1 か所。文でなく、起きた場所・SDK の error の kind / code・渡した設定で先に分け、文を見るのは個人の認証の欠落だけにする
 * （path や設定の値に "auth" などの語が入っていても、原因が化けない）。
 * 実行子（session-child）が原因を決めて親へ渡し、親は原因 → 契約の code と、利用者に見せる文（設定の値を写さない決まった文）にする。
 */
import type { RunErrorCode } from "../../runtime/errors.ts";

export type JaiStartCause =
  | "sdk_missing"
  | "sdk_broken"
  | "sdk_version"
  | "platform"
  | "addon"
  | "addon_arch"
  | "auth"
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
    "Studio の project の認証を使えません（project に当たる profile が無いか、項目が欠けている）。jai-tui で project を設定し直すか、project の指定を外してください。JAI_API_KEY を使う時は project を指定できません",
  sdk_missing: `JAI の SDK が置かれていません。管理者が SDK を置くと使えます${SETUP}`,
  sdk_version: `JAI の SDK の版が、この bantou の対応の版と違います。対応の版の SDK を置き直してください${SETUP}`,
  platform: "JAI は、この OS・CPU では使えません",
  addon: `JAI の SDK の addon を読み込めず、実行子を起こせません。SDK を置き直してください${SETUP}`,
  auth: "JAI の認証の資格情報が足りません。jai-tui で認証し直すか、JAI_API_KEY と JAI_USER_ID を確かめてください",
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

/** SDK の error（kind・code・message）と、渡した設定から原因を決める。分からなければ undefined（provider_error になる）。 */
export function jaiStartCauseOf(e: { kind?: string; code?: string; message?: string }, given: { project?: boolean; cwdMissing?: boolean } = {}): JaiStartCause | undefined {
  const message = e.message ?? "";
  if (e.kind === "spawn") return WRONG_ARCH.test(message) ? "addon_arch" : "addon";
  if (e.kind === "version" || e.code === "version") return "sdk_version";
  if (e.kind === "unsupported" || e.code === "unsupportedPlatform") return "platform";
  if (e.code === "resumeFailed") return "session";
  if (e.code === "invalidConfig") return given.cwdMissing ? "cwd" : given.project ? "auth_project" : undefined;
  if (e.kind === "exited") return "lost";
  return NO_CREDENTIAL.test(message) ? "auth" : undefined;
}

export const jaiStartCode = (cause: JaiStartCause | undefined): RunErrorCode => (cause ? CODE[cause] : "provider_error");
/** SDK の error の code のうち、そのまま名前として出してよい物（こちらで決めた語だけ。他は "error"）。 */
const KNOWN_NAMES: ReadonlySet<string> = new Set(["internal", "resumeFailed", "version", "spawn", "exited", "protocol", "invalidConfig", "unsupportedPlatform", "unsupported", "timeout", "not_sent", "busy", "error"]);
export const jaiSafeName = (x: string | undefined): string => (x !== undefined && KNOWN_NAMES.has(x) ? x : "error");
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
