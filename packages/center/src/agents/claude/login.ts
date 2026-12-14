/**
 * claude の再ログインの操作。`/login` を pty に打ち込み（Esc → /login → Enter）、supervisor が pty 出力から拾う
 * loginUrl / auth / loginError を待つ。コードの形・入力の間隔・失敗の文言の読み替えは claude のもの。
 * 失敗は理由の種類（invalid-code / save-failed / other）で本体に返す（文言の検知は remote-control.ts）。
 */
import type { Core } from "../../core.js";
import type { Logger } from "../../log.js";
import type { LoginFailureKind, LoginFlow } from "../../login.js";
import type { RemoteControlSupervisor } from "../../remote-control.js";
/** claude の login の失敗の文言（画面に出る文）。 */
export const LOGIN_SAVE_FAILED_TEXT = "Couldn't save your login";
export const LOGIN_INVALID_CODE_TEXT = "Invalid code";

/** claude の失敗の文言を、理由の種類にする（失敗が無ければ null）。 */
export function loginFailureKind(error: string | null): LoginFailureKind | null {
  if (error === null) return null;
  if (error === LOGIN_INVALID_CODE_TEXT) return "invalid-code";
  if (error === LOGIN_SAVE_FAILED_TEXT) return "save-failed";
  return "other";
}

/** 入力の間隔と待ち上限（テストで短くする）。 */
export interface LoginTimings {
  /** Esc で前の表示を閉じてから `/login` を打つまで。 */
  escapeMs: number;
  /** `/login` を打ってから、方法の選択（Enter）まで。 */
  menuMs: number;
  /** コードを打ってから Enter を別送するまで（同じチャンクだと貼り付け扱いで Enter が落ちる）。 */
  enterMs: number;
  /** 認証 URL を待つ上限。 */
  urlTimeoutMs: number;
  /** コード投入の結果を待つ上限。 */
  codeTimeoutMs: number;
  /** 状態の確認間隔。 */
  pollMs: number;
}

export const DEFAULT_LOGIN_TIMINGS: LoginTimings = {
  escapeMs: 300,
  menuMs: 1500,
  enterMs: 300,
  urlTimeoutMs: 15_000,
  codeTimeoutMs: 30_000,
  pollMs: 200,
};

/** 認証コード。英数字と `#` `_` `-`（claude が表示するコードは `<code>#<state>`）。 */
export const LOGIN_CODE = /^[A-Za-z0-9#_-]{1,512}$/;

const ESC = Buffer.from("\u001b");
const ENTER = Buffer.from("\r");

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createClaudeLoginFlow(opts: {
  supervisor: RemoteControlSupervisor;
  core: Core;
  log: Logger;
  timings?: Partial<LoginTimings>;
}): LoginFlow {
  const { supervisor, core, log } = opts;
  const t: LoginTimings = { ...DEFAULT_LOGIN_TIMINGS, ...opts.timings };

  const send = (name: string, data: Buffer): void => {
    if (!core.input(name, data)) throw new Error(`session が実行中でない: ${name}`);
  };

  /** cond が真になるまで待つ。上限を過ぎたら false。 */
  const waitFor = async (cond: () => boolean, timeoutMs: number): Promise<boolean> => {
    const end = Date.now() + timeoutMs;
    while (!cond()) {
      if (Date.now() >= end) return false;
      await sleep(t.pollMs);
    }
    return true;
  };

  return {
    async start(name) {
      supervisor.status(name); // 未定義なら投げる
      if (!core.running(name)) throw new Error(`session が実行中でない: ${name}`);
      supervisor.resetLogin(name);
      log(`session 再ログイン開始: ${name}`);
      send(name, ESC);
      await sleep(t.escapeMs);
      send(name, Buffer.from("/login\r"));
      await sleep(t.menuMs);
      // ログイン方法の選択: 先頭（Claude account with subscription）
      send(name, ENTER);
      const prompted = (): boolean => supervisor.loginCodePrompted?.(name) === true;
      await waitFor(() => supervisor.status(name).loginUrl !== null || prompted(), t.urlTimeoutMs);
      let st = supervisor.status(name);
      // code 待ちの文が先に出た時は、URL が続けて描かれる分だけ少し待つ
      if (!st.loginUrl && prompted()) {
        await waitFor(() => supervisor.status(name).loginUrl !== null, Math.min(t.urlTimeoutMs, 1000));
        st = supervisor.status(name);
      }
      if (st.loginUrl) return { name, loginUrl: st.loginUrl };
      if (prompted()) {
        log(`session 再ログイン: ${name} 認証 URL を拾えず code 待ち（端末の URL を使う）`);
        return { name, loginUrl: null };
      }
      supervisor.endLogin?.(name);
      throw new Error(`認証 URL が出ない（${t.urlTimeoutMs}ms）: ${name}`);
    },

    async code(name, code) {
      supervisor.status(name);
      if (!LOGIN_CODE.test(code)) throw new Error("code は英数字と # _ - のみ（512 文字まで）");
      if (!core.running(name)) throw new Error(`session が実行中でない: ${name}`);
      // 前回の失敗理由を消し、今回の結果だけを見る（auth は変えない。成功で ok になる）
      supervisor.resetLogin(name);
      send(name, Buffer.from(code));
      await sleep(t.enterMs);
      send(name, ENTER);
      const settled = (): boolean => {
        const s = supervisor.status(name);
        return s.loginError !== null || (s.auth === "ok" && s.loginUrl === null);
      };
      const done = await waitFor(settled, t.codeTimeoutMs);
      const st = supervisor.status(name);
      if (!done) supervisor.endLogin?.(name);
      if (!done) throw new Error(`ログインの結果が出ない（${t.codeTimeoutMs}ms）: ${name}`);
      const ok = st.loginError === null && st.auth === "ok";
      log(`session 再ログイン結果: ${name} ok=${ok} auth=${st.auth}${st.loginError ? ` error=${st.loginError}` : ""}`);
      return { name, ok, auth: st.auth, error: st.loginError, reason: ok ? null : loginFailureKind(st.loginError) };
    },
  };
}
