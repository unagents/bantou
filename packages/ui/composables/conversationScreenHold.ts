// 会話の上端が画面の上で動く間（keyboard の出入りで上のヘッダーが消える/戻る）、途中を読んでいる行を画面の同じ所に保つ。
// 動いた分を frame ごとに scrollTop へ足すと、WebKit が小数を捨てるので少しずつずれ、出入りのたびにたまる。
// ここでは動き始める前の行の位置（y）を 1 度だけ覚え、毎回その位置へ置き直す（誤差は 1px 未満のまま、たまらない）。
// DOM には view を通して触る（test では偽物を渡す）。

export interface HoldView {
  /** 行の上端の、画面の上での位置。描かれていない行は null */
  yOf(key: string): number | null;
  /** 保つ行。会話の上端が shift だけ動いた前と後の、どちらの窓にも見えている行を選ぶ */
  pick(shift: number): string | null;
  scrollTop(): number;
  scrollTo(top: number): void;
}

/** 上端が最後に動いてから、行や高さの変化でも置き直す時間（ms）。過ぎたら、次に上端が動くまで何もしない。 */
export const HOLD_MS = 400;
/** 次の出入りの始めに、前に置いた所からこれより離れていたら、ほかの物が動かしたと見て覚え直す（px） */
const MOVED_PX = 2;

interface Hold {
  key: string;
  /** 保つ位置 */
  y: number;
  /** 最後に置けた位置（丸め・端での切り詰めが入った物） */
  placed: number;
  /** 最後に置いた時の scrollTop */
  top: number;
  until: number;
}

export class ScreenHold {
  private hold: Hold | null = null;

  constructor(
    private readonly view: HoldView,
    private readonly now: () => number = Date.now,
  ) {}

  /** 利用者が触った・別の所へ飛んだ・一番下に付いた時: 覚えた位置を捨てる。 */
  clear(): void {
    this.hold = null;
  }

  /**
   * 会話の上端が shift だけ動いた。覚えた行が置いたままなら使い続け、ほかの物が動かしていたら今の所から覚え直す。
   * 動いている間は scrollTop で見る（描く行の入れ替えで行が数 px ずれるのは、place が直す物なので数えない）。
   * 次の出入りの始めは行の位置で見る（古い頁を足した時などは、scrollTop が変わっても行は同じ所に在る）。
   */
  moved(shift: number): void {
    const h = this.hold;
    const at = h ? this.view.yOf(h.key) : null;
    const kept = h !== null && at !== null && (this.active ? Math.abs(this.view.scrollTop() - h.top) <= 1 : Math.abs(at - shift - h.placed) <= MOVED_PX);
    if (!kept) {
      const key = this.view.pick(shift);
      const y = key === null ? null : this.view.yOf(key);
      this.hold = key === null || y === null ? null : { key, y: y - shift, placed: y - shift, top: 0, until: 0 };
    }
    if (!this.hold) return;
    this.hold.top = this.view.scrollTop();
    this.hold.until = this.now() + HOLD_MS;
  }

  /** scroll した時・描き直しの前: 自分で置いた所に無い（慣性の scroll などが動かした）なら捨てる。引き戻さない。 */
  check(): void {
    if (this.active && Math.abs(this.view.scrollTop() - this.hold!.top) > 1) this.hold = null;
  }

  /** 描き直しが自分で scrollTop を置いた後に呼ぶ（check が、ほかの物の動きと取り違えない）。 */
  sync(): void {
    if (this.active) this.hold!.top = this.view.scrollTop();
  }

  /** 覚えた位置へ置く。 */
  place(): void {
    if (!this.active) return;
    const h = this.hold!;
    const at = this.view.yOf(h.key);
    if (at === null) {
      this.hold = null;
      return;
    }
    const off = at - h.y;
    if (Math.abs(off) >= 0.5) this.view.scrollTo(Math.max(0, Math.round(this.view.scrollTop() + off)));
    h.placed = this.view.yOf(h.key) ?? at;
    h.top = this.view.scrollTop();
  }

  /** 保っている間（上端が動き始めてから、止まって HOLD_MS まで） */
  get active(): boolean {
    return this.hold !== null && this.now() <= this.hold.until;
  }
}
