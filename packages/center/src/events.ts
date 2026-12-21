/** center のセッション増減・状態変化の通知（GET /events の SSE に流す）。changed = 認証状態（auth / loginUrl / loginError）か入力の停止（inputLocked）が変わった。 */
export interface SessionsEvent {
  /** updated = 名前か path を変えた（name は新しい名前）。context = コンテキスト使用状況が変わった（受け手は session_list を取り直す）。activity = 作業状態（working / needs-input / idle）が変わった（同じく取り直す）。remote = その session の remote 集計（session_list の remote）が変わった（同じく取り直す）。changed = 認証状態（auth / loginUrl / loginError）か入力の停止（inputLocked）か、呼び手の操作の外で起動の状態（state・sessionUrl・lastError。starting → connected など）が変わった（同じく取り直す）。sleep = スリープに入った・起きた（同じく取り直す）。sleepFailed = スリープを頼んだが眠らなかった（detail に理由。画面が利用者へ出す。取り直しは要らない）。 */
  reason: "created" | "deleted" | "restored" | "updated" | "context" | "activity" | "remote" | "changed" | "sleep" | "restarted" | "sleepFailed";
  name: string;
  /** sleepFailed の時だけ: スリープに至らなかった理由（短い日本語）。 */
  detail?: string;
  /** 利用者の操作でなく、エージェントの削除の引き継ぎによる自動の変更の時だけ付く（agent-deleted）。旧い受け手は無視する。利用者が替えた時には付けない。 */
  cause?: "agent-deleted";
}

/** session の turn の終わりの最後の応答（GET /events の SSE event `session-message`）。 */
export interface SessionMessage {
  /** どの session の物か。 */
  session: string;
  /** 最後の応答の文。 */
  text: string;
  /** 届いた時刻（ISO、center の時計）。 */
  at: string;
}

export interface EventHub {
  publish(ev: SessionsEvent): void;
  /** 購読する。戻り値は解除。 */
  subscribe(listener: (ev: SessionsEvent) => void): () => void;
  /** turn の終わりの最後の応答を流す。 */
  publishMessage(m: SessionMessage): void;
  subscribeMessage(listener: (m: SessionMessage) => void): () => void;
}

export function createEventHub(): EventHub {
  const listeners = new Set<(ev: SessionsEvent) => void>();
  const messageListeners = new Set<(m: SessionMessage) => void>();
  return {
    publish(ev) {
      for (const l of [...listeners]) l(ev);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    publishMessage(m) {
      for (const l of [...messageListeners]) l(m);
    },
    subscribeMessage(listener) {
      messageListeners.add(listener);
      return () => void messageListeners.delete(listener);
    },
  };
}
