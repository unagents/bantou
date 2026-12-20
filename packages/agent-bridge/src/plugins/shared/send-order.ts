/**
 * 会話の発言と、操作（中断・モデル・権限の mode の変更）の順。対話の plugin（Claude・Codex）が使う。
 *  - 発言（send）は、頼まれた順に 1 つずつ渡す。
 *  - 操作（op）は、先に頼まれた発言の「自分の側の仕事」（添付の読み・書き込み）が済んでから渡す。「送る → 中断」の中断が先に届かない。
 *  - 相手を待っている発言（peer で包んだ間。相手の返事・準備・起こし直しを待つ）は待たない。待つと、相手が答えない間、止める指示が届かない。
 *  - 発言は、先に頼まれた操作を渡した後に渡す（操作の答えは待たない）。
 *  - 中断（op の hurry）は、相手を待っている発言をその場で進められる時だけ、進めてから渡す（中断の後に、前に頼んだ発言が新しい turn で走らない様に）。
 */
export type SendOrder = {
  send<T>(f: () => Promise<T>): Promise<T>;
  /** 相手を待つ所を包む。待つ間は、操作が先へ進める */
  peer<T>(p: Promise<T>, quiet?: boolean): Promise<T>;
  /** f は、呼ばれた所で同期に相手へ書く物にする（次の発言は、f を呼んだ後に渡す）。open = 相手の口が開くまで（頼まれた順は、op を呼んだ所で決まる） */
  op<T>(f: () => Promise<T>, o?: { open?: Promise<unknown>; /** 待っている発言を進められるなら進めて true を返す。true の時は、先に頼まれた発言が全部渡るまで待つ */ hurry?: () => boolean }): Promise<T>;
  /** 渡し終えていない発言が在るか */
  readonly sending: boolean;
};

/** onWait: 発言が相手を待ち始めた（true）・待ち終えた（false）。quiet で包んだ待ちは知らせない */
export function createSendOrder(onWait?: (waiting: boolean) => void): SendOrder {
  let sends: Promise<unknown> = Promise.resolve(); // 最後の発言の終わり
  let ops: Promise<unknown> = Promise.resolve(); // 最後の操作を渡した所
  let asked = 0;
  let finished = 0;
  let onPeer = 0;
  const wakes: (() => void)[] = [];
  const wake = () => { for (const f of wakes.splice(0)) f(); };
  const ownWork = async (upto: number) => { while (finished < upto && onPeer === 0) await new Promise<void>((r) => wakes.push(r)); };
  const settled = (p: Promise<unknown>) => p.then(() => undefined, () => undefined);
  return {
    send(f) {
      asked++;
      const before = Promise.all([sends, ops]);
      const p = before.then(f);
      sends = settled(p).then(() => { finished++; wake(); });
      return p;
    },
    async peer(p, quiet = false) {
      onPeer++;
      if (!quiet) onWait?.(true);
      wake();
      try { return await p; } finally { onPeer--; if (!quiet) onWait?.(false); }
    },
    op<T>(f: () => Promise<T>, o: { open?: Promise<unknown>; hurry?: () => boolean } = {}): Promise<T> {
      const upto = asked;
      // 操作の答えを、次の発言が待たない様に、渡した所（issued）と答え（answer）を分ける
      const turn = async () => {
        await o.open;
        await ownWork(upto);
        if (finished < upto && o.hurry?.()) while (finished < upto) await new Promise<void>((r) => wakes.push(r));
      };
      const issued = ops.then(turn).then(() => { const answer = f(); answer.catch(() => undefined); return { answer }; });
      ops = settled(issued);
      return issued.then((r) => r.answer);
    },
    get sending() { return finished < asked; },
  };
}
