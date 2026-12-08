/** 本物の codex 0.174.0 の入力欄の実測（Ctrl-C・Ctrl-U・Tab・上矢印・順番待ち・許可の画面など）に合わせた、key 単位の模型。 */
const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (t: string): string[] => [...seg.segment(t)].map((x) => x.segment);

type Item = { s: string; tok?: true };

export class FakeCodexInput {
  items: Item[] = [];
  activity: "idle" | "working" | "needs-input" = "idle";
  exited = false;
  history: string[] = [];
  queued: string[] = [];
  /** 消した文（Ctrl-Y・F7・Alt+Z で戻る）。 */
  killed = "";
  /** Enter・Tab で送った文（記録に出る物）。 */
  submitted: string[] = [];
  aborted = false;

  text(): string {
    return this.items.map((x) => x.s).join("");
  }
  get empty(): boolean {
    return this.items.length === 0;
  }
  private set(t: string): void {
    this.items = graphemes(t).map((s) => ({ s }));
  }
  private clear(): void {
    if (this.items.length > 0) this.killed = this.text();
    this.items = [];
  }
  private send(): void {
    const t = this.text();
    this.history.push(t);
    this.submitted.push(t);
    this.items = [];
  }
  /** 利用者または center が端末へ書いた列を、key に分けて処理する。 */
  write(data: string): void {
    if (this.exited) return;
    let i = 0;
    while (i < data.length && !this.exited) {
      if (data.startsWith("\x1b[200~", i)) {
        const end = data.indexOf("\x1b[201~", i + 6);
        const body = data.slice(i + 6, end === -1 ? data.length : end);
        i = end === -1 ? data.length : end + 6;
        if (this.activity === "needs-input") continue; // 許可の画面に貼った文は捨てられる
        if (body.length > 1000) this.items.push({ s: body, tok: true });
        else for (const g of graphemes(body)) this.items.push({ s: g });
        continue;
      }
      const m = /^\x1b\[[0-9;?<>=]*[ -/]*[@-~]/.exec(data.slice(i));
      if (m) {
        i += m[0].length;
        this.csi(m[0]);
        continue;
      }
      const c = data[i];
      if (c === "\x1b") {
        const n = data[i + 1];
        if (n === "z") {
          i += 2;
          this.undo();
        } else if (n !== undefined && n >= " " && n !== "\x7f" && n !== "[" && n !== "O") {
          i += 2;
        } else if (n === "\x7f") {
          i += 2;
          this.word();
        } else if (n === "\r") {
          i += 2;
          if (this.activity !== "needs-input") this.items.push({ s: "\n" });
        } else {
          i += n === "O" ? 3 : 1;
          this.esc();
        }
        continue;
      }
      i += 1;
      if (this.activity === "needs-input") continue;
      this.key(c, data, i - 1);
      if (c >= " " && c !== "\x7f") {
        // 文字は書記素ごとに足す（key() は 1 code unit 目だけを足したので、残りを足し直す）
        const g = graphemes(data.slice(i - 1))[0];
        i += g.length - 1;
        if (g.length > 1) this.items[this.items.length - 1] = { s: g };
      }
    }
  }
  private esc(): void {
    if (this.activity === "working") this.aborted = true;
  }
  private csi(seq: string): void {
    if (this.activity === "needs-input") return;
    if (seq === "\x1b[A" && this.empty && this.history.length > 0) this.set(this.history[this.history.length - 1]);
    if (seq === "\x1b[18~") this.undo();
  }
  private undo(): void {
    if (this.activity === "needs-input") return;
    if (this.killed !== "") for (const g of graphemes(this.killed)) this.items.push({ s: g });
  }
  private word(): void {
    while (this.items.length > 0 && /^\s$/.test(this.items[this.items.length - 1].s)) this.items.pop();
    const last = this.items[this.items.length - 1];
    if (!last) return;
    const w = (x: Item): boolean => /^[\p{L}\p{N}_]$/u.test(x.s);
    const cls = w(last);
    while (this.items.length > 0 && !/^\s$/.test(this.items[this.items.length - 1].s) && w(this.items[this.items.length - 1]) === cls) this.items.pop();
  }
  private key(c: string, _d: string, _at: number): void {
    switch (c) {
      case "\x03":
        if (!this.empty) this.clear();
        else if (this.activity === "idle") this.exited = true;
        else this.aborted = true;
        return;
      case "\x15": {
        if (this.empty) return;
        const last = this.items[this.items.length - 1];
        if (last.s === "\n") this.items.pop();
        else {
          const cut: Item[] = [];
          while (this.items.length > 0 && this.items[this.items.length - 1].s !== "\n") cut.unshift(this.items.pop()!);
          this.killed = cut.map((x) => x.s).join("");
        }
        return;
      }
      case "\x7f":
      case "\x08":
        this.items.pop();
        return;
      case "\x17":
        this.word();
        return;
      case "\r":
        if (!this.empty) this.send();
        return;
      case "\t":
        if (this.empty) return;
        if (this.activity === "working") {
          this.queued.push(this.text());
          this.items = [];
        } else this.send();
        return;
      case "\n":
        this.items.push({ s: "\n" });
        return;
      case "\x19":
        this.undo();
        return;
      default:
        if (c >= " ") this.items.push({ s: c });
    }
  }
  /** 中断した: 順番待ちの文は、入力欄に戻る（中断した発言そのものは戻らない）。 */
  abort(): void {
    for (const q of this.queued) for (const g of graphemes(q)) this.items.push({ s: g });
    this.queued = [];
  }
}
