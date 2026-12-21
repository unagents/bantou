/**
 * 会話の道の session（jai・codex・claude の会話の表示）へ、預かった知らせを発言で渡す配線（daemon.ts から切り出し。test から作れる）。
 * 端末の受け口が無いので、supervisor の状態から probe を作り、発言（send）で渡し、会話の event の log で届いたかを確かめる。
 */
import type { NoticeResult } from "./agents/types.js";
import type { SessionActivity } from "./session-activity.js";
import { wakeOnHeldPolicy } from "./stand-in-bridge.js";

type SupervisorView = { state: string; inputLocked?: boolean; sessionId?: string | null };
type EventView = { kind: string; text?: string; at?: number };

export function createConversationNotice(deps: {
  isConversation: (name: string) => boolean;
  supervisorOf: (name: string) => SupervisorView | undefined;
  send: (name: string, text: string) => Promise<boolean> | boolean | undefined;
  /** 会話の event の新しい方（古い → 新しい）。 */
  eventsOf: (name: string) => readonly EventView[] | undefined;
  /** 端末の道で知らせを入れる道が在るか。 */
  hasNoticePath: (name: string) => boolean | undefined;
}) {
  const running = (name: string): boolean => {
    const sup = deps.supervisorOf(name);
    return !!sup && (sup.state === "ready" || sup.state === "busy") && !sup.inputLocked;
  };
  return {
    running,
    probe: (name: string) => {
      const sup = deps.supervisorOf(name);
      return { running: running(name), ...(sup?.sessionId ? { conversationId: sup.sessionId } : {}), afterAbort: false, firstTurnStarted: true, ready: sup?.state === "ready" || sup?.state === "busy", busyStartup: sup?.state === "starting" };
    },
    /** 起動が済んだ（ready）session は、event がまだ無く activity が unknown でも idle（起動直後の知らせを待たせない）。 */
    stateOf: (name: string, activity: SessionActivity | undefined): SessionActivity => {
      const a = activity ?? "unknown";
      if (a === "unknown" && deps.isConversation(name) && deps.supervisorOf(name)?.state === "ready" && !deps.supervisorOf(name)?.inputLocked) return "idle";
      return a;
    },
    wakeOnHeld: (name: string): boolean => wakeOnHeldPolicy({ conversation: deps.isConversation(name), terminalPath: deps.hasNoticePath(name) !== false }),
    enqueue: async (name: string, text: string): Promise<NoticeResult> => {
      if (!running(name)) return { queued: false, reason: "not-running" };
      const ok = await Promise.resolve(deps.send(name, text)).catch(() => false);
      return ok === true ? { queued: true, delivered: Promise.resolve(true), recheck: async () => true } : { queued: false, reason: "conversation-send-failed" };
    },
    /** 会話の記録に、その知らせの発言が在る時だけ true。無ければ false（渡し直す）。 */
    alreadyDelivered: async (name: string, text: string, _conv?: string, _since?: number, sentAt?: number): Promise<boolean> => {
      try {
        const evs = deps.eventsOf(name) ?? [];
        return evs.some((e) => e.kind === "user_message" && typeof e.text === "string" && e.text.trim() === text.trim() && (sentAt === undefined || e.at === undefined || e.at >= sentAt));
      } catch {
        return false;
      }
    },
  };
}
