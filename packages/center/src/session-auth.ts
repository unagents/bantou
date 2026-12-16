import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isTempKey, mainOf } from "./temp/types.js";

/** セッション向け窓口（/mcp/session）の使い捨て token。session 名に束縛し、session の起動ごとに作り直す。 */
export interface SessionTokens {
  /** name 用の token を新しく発行する（前の token は無効になる）。 */
  issue(name: string): string;
  /** token が name に発行された現在のものか。 */
  verify(name: string, token: string): boolean;
  revoke(name: string): void;
  /** name の今の世代（issue のたびに 1 増える。起動 1 回 = 1 世代）。 */
  generation(name: string): number;
  /** name に今使える token が在るか（session の process が動いている間）。 */
  has(name: string): boolean;
  /**
   * 世代の切り替わり・失効を聞く。issue = 新しい process が始まった（それ以前の世代の接続は不要）、revoke = process が終わった（今の世代までの接続は不要）。
   * upTo 以下の世代の接続を閉じる。聞き手の失敗は無視する。
   */
  subscribe(fn: (name: string, upTo: number) => void): () => void;
  /**
   * 一時チャット（sub）の token。main の token とは別の表。key = `<session>#temp`（temp/types.ts の tempKey）。
   * main の issue・revoke・verify には影響しない。key の形でなければ投げる。
   */
  issueSub(key: string): string;
  verifySub(key: string, token: string): boolean;
  revokeSub(key: string): void;
  hasSub(key: string): boolean;
  /**
   * 窓口の header（X-Bantou-Session）の名前と token から、役割と main の session 名を決める。
   * name が sub の key（`<session>#temp`）なら sub の表で、そうでなければ main の表で確かめる。通らなければ undefined。
   */
  authenticate(name: string, token: string): { role: "main" | "sub"; main: string } | undefined;
}

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

export function createSessionTokens(): SessionTokens {
  const tokens = new Map<string, string>();
  const subTokens = new Map<string, string>();
  const gens = new Map<string, number>();
  const listeners = new Set<(name: string, upTo: number) => void>();
  const emit = (name: string, upTo: number): void => {
    for (const fn of [...listeners]) {
      try {
        fn(name, upTo);
      } catch {
        /* 聞き手の失敗で token の操作は止めない */
      }
    }
  };
  return {
    issue(name) {
      const t = randomBytes(24).toString("hex");
      tokens.set(name, t);
      const g = (gens.get(name) ?? 0) + 1;
      gens.set(name, g);
      emit(name, g - 1);
      return t;
    },
    generation: (name) => gens.get(name) ?? 0,
    has: (name) => tokens.has(name),
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    verify(name, token) {
      const t = tokens.get(name);
      if (t === undefined) return false;
      return timingSafeEqual(digest(t), digest(token));
    },
    revoke(name) {
      if (!tokens.delete(name)) return;
      emit(name, gens.get(name) ?? 0);
    },
    issueSub(key) {
      if (!isTempKey(key)) throw new Error(`一時チャットの鍵ではない: ${key}`);
      const t = randomBytes(24).toString("hex");
      subTokens.set(key, t);
      return t;
    },
    verifySub(key, token) {
      const t = subTokens.get(key);
      if (t === undefined) return false;
      return timingSafeEqual(digest(t), digest(token));
    },
    revokeSub(key) {
      if (!subTokens.delete(key)) return;
      emit(key, gens.get(key) ?? 0); // その鍵の接続を閉じる
    },
    hasSub: (key) => subTokens.has(key),
    authenticate(name, token) {
      const main = mainOf(name);
      if (main !== undefined) {
        const t = subTokens.get(name);
        return t !== undefined && timingSafeEqual(digest(t), digest(token)) ? { role: "sub", main } : undefined;
      }
      const t = tokens.get(name);
      return t !== undefined && timingSafeEqual(digest(t), digest(token)) ? { role: "main", main: name } : undefined;
    },
  };
}
