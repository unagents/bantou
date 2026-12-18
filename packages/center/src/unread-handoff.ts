/**
 * claude を止める時（改名・スリープ・リセッション・center の終了）の未読の引き取りと受け渡しの配線。
 * broker は登録が外れると、その登録宛ての未確認の message を消す。止める直前に引き取って（ack はしない）file に残し、止めた後に次の claude へ渡す。
 * daemon と、通しの test が同じ配線を使う。
 */
import { realpathSync } from "node:fs";
import type { LinkPeer, PeerMark, ServerLink, TakenMessage } from "./server-link.js";
import type { SleepGate } from "./sleep-gate.js";
import { isDefaultAgent } from "./agents/registry.js";

/** 止める前に控える物: 渡す先の印と、止める claude の登録（後で同じ名前で現れた別の登録から引き取らない）。 */
interface TakeCtx {
  mark?: PeerMark;
  only?: ReadonlySet<string>;
  /** 止める前に控えた、読んでよい登録の条件（改名で作業 dir が移っても、止める claude の dir で見る）。 */
  where?: (p: LinkPeer) => boolean;
}

/** この center が起こした claude の登録か: 同じ host 名かつ session の作業 dir。どちらかが欠けた登録は読まない。 */
export function ownedPeer(owner: { hostname: string; cwd: string } | undefined): (p: LinkPeer) => boolean {
  if (!owner || !owner.hostname || !owner.cwd) return () => false;
  const dirs = new Set([owner.cwd]);
  try {
    dirs.add(realpathSync(owner.cwd));
  } catch {
    // dir が無い（移した後など）。書かれた path だけで見る
  }
  return (p) => typeof p.hostname === "string" && p.hostname === owner.hostname && typeof p.cwd === "string" && dirs.has(p.cwd);
}

interface Taken {
  msgs: TakenMessage[];
  mark?: PeerMark;
}

export function createUnreadHandoff(deps: {
  link: Pick<ServerLink, "takeUnread" | "peerMarkOf">;
  /** gate は sessions の後に作るので、呼ばれる時に参照する。 */
  gate: () => Pick<SleepGate, "adopt" | "deliverKept" | "unadopt">;
  peerName: (name: string) => string;
  /**
   * session の claude を起こした host と作業 dir。在れば、この条件に合う登録だけから読む（同じ broker の別の host や、関係ない同じ名前の登録を読まない）。
   * 在って undefined を返す session は読まない。省略時は絞らない（test 用）。
   */
  ownerOf?: (name: string) => { hostname: string; cwd: string } | undefined;
}) {
  const { link, gate, peerName } = deps;
  const whereOf = (name: string): ((p: LinkPeer) => boolean) | undefined => (deps.ownerOf ? ownedPeer(deps.ownerOf(name)) : undefined);
  return {
    /** 止める前に、渡す先の印と、止める claude の登録を控える（改名の後、古い登録が消えるまで引き取る時に使う）。投げない。 */
    prepareTake: async (name: string, to: string): Promise<unknown> => {
      const [mark, own] = await Promise.all([link.peerMarkOf(peerName(to)), link.peerMarkOf(peerName(name))]);
      const where = whereOf(name);
      return { mark: mark ?? undefined, only: own?.exclude ?? new Set<string>(), ...(where ? { where } : {}) } satisfies TakeCtx;
    },
    /** 止める直前: name の登録宛ての未読を引き取り、to の file に残す。渡す先の名前の印も止める前に控える（restartFresh は同じ名前。止めた claude の古い登録へ送って消さない）。 */
    takeUnread: async (name: string, to: string, ctx?: unknown): Promise<unknown[]> => {
      const c = ctx as TakeCtx | undefined;
      const msgs = await link.takeUnread(peerName(name), undefined, c?.only, c ? c.where : whereOf(name));
      if (msgs.length === 0) return [];
      await gate().adopt(to, msgs, { deliver: false });
      const mark = c ? c.mark : ((await link.peerMarkOf(peerName(to))) ?? undefined);
      return [{ msgs, mark } satisfies Taken];
    },
    deliverKept: async (to: string, taken: unknown[]): Promise<void> => {
      for (const t of taken as Taken[]) await gate().deliverKept(to, t.msgs, t.mark);
    },
    undoTaken: (to: string, taken: unknown[]): void => {
      for (const t of taken as Taken[]) gate().unadopt(to, t.msgs);
    },
    /** center の終了: 起きている session の未読を file に残すだけ（次の起動の restoreStored が渡す）。 */
    keepOnClose: async (names: string[], timeoutMs = 1_000): Promise<void> => {
      await Promise.all(names.map(async (n) => gate().adopt(n, await link.takeUnread(peerName(n), timeoutMs, undefined, whereOf(n)), { deliver: false }).catch(() => {})));
    },
  };
}

/**
 * claude の session が準備完了になった時、止める時に引き取った預かり（pending-sleep-messages）が残っていれば渡す（gate.onReady）。
 * 通すのは能力 messenger が in-session の部品だけ。stand-in の session（codex）は通さない（身代わりが受けた物は身代わりの側で預かる）。眠っている session は gate が起こさない。
 * daemon と test が同じ配線を使う。
 */
export function wireReadyHandoff(o: {
  events: { subscribe(l: (name: string, evs: readonly { type: string }[]) => void): () => void };
  infoOf: (name: string) => { agent?: string; capabilities?: { messenger?: string } | null } | undefined;
  gate: () => Pick<SleepGate, "onReady">;
  log: (l: string) => void;
}): () => void {
  return o.events.subscribe((name, evs) => {
    if (!evs.some((e) => e.type === "ready")) return;
    const s = o.infoOf(name);
    if (!s) return;
    // 能力 messenger が in-session の部品だけ通す。能力が無い（null・省略）時は既定の部品だけ（前と同じ）
    const messenger = s.capabilities?.messenger;
    if (messenger === undefined ? !isDefaultAgent(s.agent) : messenger !== "in-session") return;
    void o.gate().onReady(name).catch((e: unknown) => o.log(`準備完了の受け渡しに失敗: ${name} ${e instanceof Error ? e.message : String(e)}`));
  });
}
