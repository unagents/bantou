/**
 * claude の画面（pty の出力）の読み取り。remote-control.ts から移した（add-agent-adapters task 2.2）。
 * 接続の判定、遠隔の URL、認証、信頼・参照フォルダの確認の画面、自動の同意。文言は claude のもの。
 */
import { SETUP_SCREENS, type SetupScreen } from "./setup-screens.js";
import { findAuthUrl } from "./auth-url.js";
import type { AgentEvent, ScreenReader } from "../types.js";

const SESSION_URL = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+/;
const ANY_URL = /https:\/\/[^\s"'<>)\]]+/g;

/** 1 行から session URL と environment URL を拾う。 */
export function extractUrls(text: string): { sessionUrl?: string; environmentUrl?: string } {
  const out: { sessionUrl?: string; environmentUrl?: string } = {};
  const s = SESSION_URL.exec(text);
  if (s) out.sessionUrl = s[0];
  for (const u of text.match(ANY_URL) ?? []) {
    if (u.includes("environment=env_")) {
      out.environmentUrl = u;
      break;
    }
  }
  return out;
}

/** 接続完了の行か。 */
export function detectConnected(line: string): boolean {
  return /\bConnected\b/.test(line);
}

// claude（2.1.319 で実在確認）の認証まわりの表示文言
/** API が 401 等を返し、再ログインが要る。 */
export const LOGIN_REQUIRED_TEXT = "Please run /login";
/** `/login` のコード投入後、保存に失敗（macOS の keychain ロック時）。 */
export const LOGIN_SAVE_FAILED_TEXT = "Couldn't save your login";
/** `/login` 成功。 */
export const LOGIN_SUCCESS_TEXT = "Login successful";
/** `/login` のコードが不正。 */
export const LOGIN_INVALID_CODE_TEXT = "Invalid code";
/** 認証文言の照合に残す直近の text（文字数）。文言はチャンクを跨ぎ得る。 */
export const AUTH_TAIL = 400;
/** 確認の画面の照合に残す尾（題から末尾の案内まで入る長さ）。 */
const SETUP_TAIL = 900;
/** 続きの描画に数える文字（文字か数字。点滅・cursor・罫線だけの出力は数えない） */
const CONTENT = /[\p{L}\p{N}]/u;
/** remote-control が有効になった時の表示。字抜けを許して照合する（URL も空白も欠けて描かれ、完全一致では拾えない事が在る）。 */
export const CONNECTED_TEXT = "/remote-control is active";
/** CONNECTED_TEXT の照合で許す字抜け。 */
export const CONNECTED_DROPS = 2;
/** 認証 URL の照合に残す直近の text（文字数）。URL は 500 文字前後で、TUI の折返しで複数チャンクに分かれる。 */
export const LOGIN_URL_TAIL = 2048;
/** `/login` が code を待つ時の文。 */
export const LOGIN_CODE_PROMPT_TEXT = "Paste code here";


/**
 * text から `/login` の認証 URL を拾う。折返しの単独改行は除き、URL の直後に URL 以外の文字（空行等）が続くものだけ
 * （チャンクの末尾で切れた途中の URL は採らない）。
 */
export function findLoginUrl(text: string): string | undefined {
  return findAuthUrl(text);
}

export type AuthEvent =
  | { kind: "login_required" }
  | { kind: "save_failed" }
  | { kind: "success" }
  | { kind: "invalid_code" };

/**
 * 字抜けを許す照合。wrapper の text は TUI の差分描画のせいで空白が無く、文字も一部落ちる
 * （実測: `Couldn't save your login. If your Mac's keychain is locked` が `Could't ave yo login.IfyourMac'skeyhainislocked`）。
 * 空白を除いた needle を、hay の連続した文字列に対して、needle 側の文字を maxDrops 個まで飛ばして順に合わせる
 * （hay 側への挿入は許さない）。見つかれば hay 上の位置、無ければ -1。
 */
export function fuzzyIndexOf(hay: string, needle: string, maxDrops: number): number {
  const n = needle.replace(/\s+/g, "");
  if (n.length === 0) return -1;
  for (let start = 0; start < hay.length; start++) {
    let drops = 0;
    let k = start;
    let j = 0;
    while (j < n.length) {
      if (k < hay.length && hay[k] === n[j]) {
        k++;
        j++;
      } else if (++drops > maxDrops) {
        break;
      } else {
        j++;
      }
    }
    if (j === n.length && drops <= maxDrops) return start;
  }
  return -1;
}

/** 題から最後の follow までの範囲（空白を除いた文の中の位置）。当たらなければ undefined。 */
function setupScreenSpan(sh: string, s: SetupScreen): { start: number; end: number } | undefined {
  const at = fuzzyIndexOf(sh, s.text, s.drops);
  if (at < 0) return undefined;
  let from = at + Math.max(1, s.text.replace(/\s+/g, "").length - s.drops);
  for (const f of s.follow ?? []) {
    const i = fuzzyIndexOf(sh.slice(from), f.text, f.drops);
    if (i < 0) return undefined;
    from += i + Math.max(1, f.text.replace(/\s+/g, "").length - f.drops);
  }
  return { start: at, end: from };
}

/** 確認の画面に当たるか（空白を除いた文に対して。題の後に follow の文が順に続いた時だけ。字抜けは許す）。 */
export function matchesSetupScreen(sh: string, s: SetupScreen): boolean {
  return setupScreenSpan(sh, s) !== undefined;
}

/** 確認の画面が末尾で終わっているか（settleMs の画面用）。最後の当たりの後ろに maxTrail より多く続いていれば false。 */
export function endsWithSetupScreen(sh: string, s: SetupScreen): boolean {
  let off = 0;
  for (;;) {
    const m = setupScreenSpan(sh.slice(off), s);
    if (!m) return false;
    if (sh.length - (off + m.end) <= (s.maxTrail ?? 0)) return true;
    off += m.start + 1;
  }
}

/** 文言ごとに許す字抜けの数（文言の長さの 2 割程度。短い文言は誤検知を避けて少なく）。 */
const AUTH_PATTERNS: { kind: AuthEvent["kind"]; text: string; drops: number }[] = [
  { kind: "success", text: LOGIN_SUCCESS_TEXT, drops: 2 },
  { kind: "save_failed", text: LOGIN_SAVE_FAILED_TEXT, drops: 4 },
  { kind: "invalid_code", text: LOGIN_INVALID_CODE_TEXT, drops: 1 },
  { kind: "login_required", text: LOGIN_REQUIRED_TEXT, drops: 1 },
];

/**
 * text（ANSI 除去済み）に認証まわりの文言があれば、その種類を返す。空白は無視し、字抜けを少し許す。
 * 複数あれば success > save_failed > invalid_code > login_required。
 */
export function detectAuthEvent(text: string): AuthEvent | undefined {
  const hay = text.replace(/\s+/g, "");
  for (const p of AUTH_PATTERNS) {
    if (fuzzyIndexOf(hay, p.text, p.drops) >= 0) return { kind: p.kind };
  }
  return undefined;
}

// eslint-disable-next-line no-control-regex
/** 初回起動時に claude remote-control が出す有効化確認。改行なしで入力待ちになる。 */
export const CONSENT_PROMPT = "Enable Remote Control? (y/n)";

/** 認証まわりの状態を、event にする（照合の窓は読み手が持つ）。 */
function authEvents(ev: AuthEvent | undefined, url: string | undefined, at: number): AgentEvent[] {
  const out: AgentEvent[] = [];
  if (ev) {
    if (ev.kind === "login_required") out.push({ type: "login-required", at, reason: "not-logged-in" });
    else if (ev.kind === "save_failed") out.push({ type: "login-required", at, reason: "keychain-locked", message: LOGIN_SAVE_FAILED_TEXT });
    else if (ev.kind === "invalid_code") out.push({ type: "login-error", at, message: LOGIN_INVALID_CODE_TEXT });
    else out.push({ type: "login-ok", at });
  }
  if (url) out.push({ type: "login-url", at, url });
  return out;
}

/** 窓（直近の text）の大きさ（文字数）。 */
const TEXT_WINDOW = 16 * 1024;
// URL の直後に URL 文字以外が続くものだけ（窓の末尾で切れた途中の URL は採らない）
const SESSION_URL_G = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+(?=[^A-Za-z0-9_-])/g;

/** 窓から最後の session URL を拾う。 */
export function findSessionUrl(win: string): string | undefined {
  return win.match(SESSION_URL_G)?.pop();
}

/** 窓が「remote-control 有効」を示すか（URL が見つかる、または状態行）。 */
export function windowConnected(win: string): boolean {
  return findSessionUrl(win) !== undefined || /\/remote-control is active/.test(win);
}

/**
 * wrapper 経由（対話の画面）の読み手。chunk.text（wrapper が ANSI を除いた文）を読む。
 * - 接続（ready。1 起動に 1 回）と遠隔の URL（remote-url。変わった時）。
 * - 認証（login-required / login-error / login-ok / login-url）。一致したら照合の窓を捨てる（再描画で同じ文言が繰り返し流れても 1 度だけ）。
 * - 利用者の返事を待つ画面（screen-block trust。出る度）と、接続で閉じた事（screen-block-closed）。本体が「今見るべきか」を決める。
 * - 自動の同意（send-input `y\r`。1 起動に 1 回）。
 */
export function createClaudeScreen(opts: { autoConsent: boolean }): ScreenReader {
  let win = "";
  let authTail = "";
  let urlTail = "";
  let setupTail = "";
  let connectedTail = "";
  let consentSent = false;
  let readySent = false;
  let blockOpen = false;
  let settleAt: number | null = null;
  let lastUrl: string | undefined;
  let promptTail = "";
  return {
    feed(chunk, now) {
      const text = chunk.text;
      const out: AgentEvent[] = [];
      // 認証文言・認証 URL（照合は「残していた尾 + 今回の text」全体に対して行う）
      const ev = detectAuthEvent(authTail + text);
      authTail = (authTail + text).slice(-AUTH_TAIL);
      if (ev) authTail = "";
      const lurl = findLoginUrl(urlTail + text);
      urlTail = (urlTail + text).slice(-LOGIN_URL_TAIL);
      if (lurl) urlTail = "";
      out.push(...authEvents(ev, lurl, now));
      if ((promptTail + text).includes(LOGIN_CODE_PROMPT_TEXT)) {
        promptTail = "";
        out.push({ type: "login-code-prompt", at: now });
      } else promptTail = (promptTail + text).slice(-LOGIN_CODE_PROMPT_TEXT.length);
      // 利用者の返事を待つ画面
      const sh = (setupTail + text).replace(/\s+/g, "");
      setupTail = sh.slice(-SETUP_TAIL);
      if (!readySent && SETUP_SCREENS.some((s) => !s.settleMs && matchesSetupScreen(sh, s))) {
        setupTail = "";
        blockOpen = true;
        out.push({ type: "screen-block", at: now, kind: "trust" });
      } else if (!readySent) {
        // 末尾で終わる確認の画面: 当たったら待ちに入る。続きの文字が来たら末尾で判定し直す（空白・点滅・cursor だけの出力は続きに数えない）
        const settle = SETUP_SCREENS.some((s) => s.settleMs && endsWithSetupScreen(sh, s));
        if (!settle) settleAt = null;
        else if (settleAt === null || CONTENT.test(text)) settleAt = now;
      }
      win = (win + text).slice(-TEXT_WINDOW);
      if (opts.autoConsent && !consentSent && win.includes(CONSENT_PROMPT)) {
        consentSent = true;
        out.push({ type: "send-input", at: now, data: "y\r" });
      }
      const url = findSessionUrl(win);
      if (url && url !== lastUrl) {
        lastUrl = url;
        out.push({ type: "remote-url", at: now, url });
      }
      // 接続の表示（字抜けを許す照合。空白を除いた尾）
      const ch = (connectedTail + text).replace(/\s+/g, "");
      connectedTail = ch.slice(-AUTH_TAIL);
      if (!readySent && (windowConnected(win) || fuzzyIndexOf(ch, CONNECTED_TEXT, CONNECTED_DROPS) >= 0)) {
        readySent = true;
        out.push({ type: "ready", at: now });
        if (blockOpen) {
          blockOpen = false;
          out.push({ type: "screen-block-closed", at: now, kind: "trust" });
        }
      }
      return out;
    },
    poll(now) {
      if (readySent || settleAt === null) return [];
      const ms = Math.max(...SETUP_SCREENS.map((s) => s.settleMs ?? 0));
      if (now - settleAt < ms) return [];
      settleAt = null;
      setupTail = "";
      blockOpen = true;
      return [{ type: "screen-block", at: now, kind: "trust" }];
    },
    reset() {
      settleAt = null;
      win = authTail = urlTail = setupTail = connectedTail = "";
      consentSent = readySent = blockOpen = false;
      lastUrl = undefined;
    },
  };
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * 従来の形（`claude remote-control` を直に起こす。stdout の文）の読み手。1 行ずつ読み、
 * session URL・environment URL・接続の行を拾う。有効化の確認（`Enable Remote Control? (y/n)`）には `y\n` を 1 度だけ返す。
 */
export function createClaudeProjectScreen(opts: { autoConsent: boolean }): ScreenReader {
  let buf = "";
  let consentTail = "";
  let consentSent = false;
  let readySent = false;
  const line = (l: string, now: number): AgentEvent[] => {
    const out: AgentEvent[] = [];
    const clean = l.replace(ANSI, "");
    const urls = extractUrls(clean);
    if (urls.sessionUrl) out.push({ type: "remote-url", at: now, url: urls.sessionUrl });
    if (urls.environmentUrl) out.push({ type: "environment-url", at: now, url: urls.environmentUrl });
    if (!readySent && detectConnected(clean)) {
      readySent = true;
      out.push({ type: "ready", at: now });
    }
    return out;
  };
  return {
    feed(chunk, now) {
      const out: AgentEvent[] = [];
      if (opts.autoConsent && !consentSent) {
        consentTail = (consentTail + chunk.text).replace(ANSI, "").slice(-200);
        if (consentTail.includes(CONSENT_PROMPT)) {
          consentSent = true;
          out.push({ type: "send-input", at: now, data: "y\n" });
        }
      }
      buf += chunk.text;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) out.push(...line(l, now));
      return out;
    },
    // 改行で終わらない最後の行も拾う
    end(now) {
      const rest = buf;
      buf = "";
      return rest ? line(rest, now) : [];
    },
    reset() {
      buf = consentTail = "";
      consentSent = readySent = false;
    },
  };
}
