/** 描いている行だけを見る ResizeObserver の型（test では偽物を渡す）。 */
export interface RowObserver {
  observe(el: Element): void;
  unobserve(el: Element): void;
  disconnect(): void;
}

/**
 * 子の部品の中だけで高さが変わった行（理由の欄・details の開閉・error の表示）を測り直す。
 * 描いている行の要素を key ごとに 1 つ見て、変わった高さを measure へ渡し、どれかが変わったら 1 回だけ changed を呼ぶ。
 */
export function createRowResize(
  make: (cb: (entries: readonly { target: Element }[]) => void) => RowObserver,
  measure: (key: string, height: number) => boolean,
  changed: () => void,
) {
  const keyOf = new Map<Element, string>();
  const elOf = new Map<string, Element>();
  const ro = make((entries) => {
    let any = false;
    for (const e of entries) {
      const key = keyOf.get(e.target);
      if (key === undefined) continue;
      const h = (e.target as HTMLElement).offsetHeight;
      if (h > 0 && measure(key, h)) any = true;
    }
    if (any) changed();
  });
  function untrack(key: string) {
    const old = elOf.get(key);
    if (!old) return;
    ro.unobserve(old);
    keyOf.delete(old);
    elOf.delete(key);
  }
  return {
    /** 行の ref から呼ぶ。el が null（外れた）なら見るのをやめる。 */
    track(key: string, el: Element | null) {
      if (!el) return untrack(key);
      if (elOf.get(key) === el) return;
      untrack(key);
      elOf.set(key, el);
      keyOf.set(el, key);
      ro.observe(el);
    },
    untrack,
    /** 描いている行の要素 */
    elementOf(key: string): Element | undefined {
      return elOf.get(key);
    },
    /** 見ている行の数（test 用） */
    get size() {
      return elOf.size;
    },
    disconnect() {
      ro.disconnect();
      keyOf.clear();
      elOf.clear();
    },
  };
}
