// 端末の自動応答（端末が問い合わせに返す定型の列）の判定。依存なしの純粋な関数。
// center（起動直後の入力の停止中も通す列の判定）と画面（packages/ui）が同じ物を使う。
//
// 自動応答は利用者の key と同じ経路（端末の入力）で来る。通す列:
//   DA1 `ESC [ ? Ps;… c` / DA2 `ESC [ > Ps;… c` / DSR 状態 `ESC [ 0 n`・`ESC [ 3 n` / CPR `ESC [ r ; c R`（`ESC [ ? r ; c R`）
//   DECRPM `ESC [ ? Ps ; Ps $ y`（`ESC [ Ps ; Ps $ y`） / XTVERSION `ESC P > | … ST` / kitty keyboard の返事 `ESC [ ? flags u`
//   OSC の色の返事 `ESC ] 4|10|11|12|17|19 ; … (BEL | ST)` / focus in・out `ESC [ I`・`ESC [ O`
// 通さない: 文字・Enter・Esc 単独・矢印・貼り付け（bracketed paste。貼り付けの中身は全部捨てる）・mouse。

const ESC = "\u001b";

/** 位置 i から始まる自動応答 1 つの長さ（無ければ 0）。 */
const REPLIES: RegExp[] = [
  /\u001b\[\?[0-9;:]*c/y, // DA1
  /\u001b\[>[0-9;:]*c/y, // DA2
  /\u001b\[[03]n/y, // DSR（状態）
  /\u001b\[\??[0-9]+;[0-9]+R/y, // CPR
  /\u001b\[\??[0-9]+;[0-9]+\$y/y, // DECRPM
  /\u001b\[\?[0-9]+u/y, // kitty keyboard の問い合わせへの返事
  /\u001b\[[IO]/y, // focus in / out
  /\u001bP>\|[^\u0007\u001b]*\u001b\\/y, // XTVERSION
  /\u001b\](?:4|10|11|12|17|19);[^\u0007\u001b]*(?:\u0007|\u001b\\)/y, // OSC の色の返事
];

const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;

function replyLengthAt(s: string, i: number): number {
  for (const re of REPLIES) {
    re.lastIndex = i;
    const m = re.exec(s);
    if (m) return m[0].length;
  }
  return 0;
}

function toLatin1(data: Uint8Array): string {
  let s = "";
  for (let i = 0; i < data.length; i += 8192) s += String.fromCharCode(...data.subarray(i, i + 8192));
  return s;
}

/**
 * 入力のうち、自動応答の部分だけを取り出す（順序は保つ。それ以外は捨てる）。
 * bracketed paste（`ESC[200~` … `ESC[201~`、終わりが無ければ末尾まで）の中は、自動応答の形をしていても捨てる。
 */
export function terminalAutoRepliesOf(data: Uint8Array): Uint8Array {
  const s = toLatin1(data);
  const out: number[] = [];
  let i = 0;
  while (i < s.length) {
    if (s.startsWith(PASTE_START, i)) {
      const end = s.indexOf(PASTE_END, i + PASTE_START.length);
      i = end < 0 ? s.length : end + PASTE_END.length;
      continue;
    }
    const n = s[i] === ESC ? replyLengthAt(s, i) : 0;
    if (n > 0) {
      for (let k = i; k < i + n; k++) out.push(s.charCodeAt(k));
      i += n;
    } else {
      i++;
    }
  }
  return Uint8Array.from(out);
}

/** 入力の全体が自動応答の列だけで出来ているか（空は false）。 */
export function isTerminalAutoReplyOnly(data: Uint8Array): boolean {
  return data.length > 0 && terminalAutoRepliesOf(data).length === data.length;
}
