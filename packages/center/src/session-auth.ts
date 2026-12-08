import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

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
}

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

export function createSessionTokens(): SessionTokens {
  const tokens = new Map<string, string>();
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
  };
}
