/**
 * worker の claude に足す引数（center 共通の設定 `workerArgs`。利用者の決定 D60）。
 * 画面では 1 行の文字のまま持ち、launch の時に center が引数の配列（launch の `workerArgs`。protocol 2.3.0）に分ける。
 */

/**
 * 1 行の文字を引数の配列に分ける。
 * - 空白（スペース・タブ・改行。shell と同じく ASCII の space・tab・LF・CR だけ）で区切る。続く空白は 1 つの区切り。
 *   全角の空白（U+3000）・NBSP 等は区切りでなく引数の中の文字（`--append-system-prompt あ　い` → ["--append-system-prompt", "あ　い"]）。
 * - '…' と "…" で囲んだ所は、中の空白ともう一方の引用符をそのまま含めて 1 つの引数の一部にする（`--settings '{"a":1}'` → ["--settings", "{\"a\":1}"]）。
 *   囲みの前後に空白無しで続く文字は同じ引数につながる（`--x="a b"` → ["--x=a b"]）。`''`・`""` は空の引数 1 つ。
 * - `\` は特別扱いしない（そのままの文字）。
 * - 閉じていない引用符・NUL 文字は投げる（引数の区切りが決まらない・claude に渡せない）。
 * 空・空白だけなら空の配列。
 */
export function splitWorkerArgs(text: string): string[] {
  if (text.includes("\0")) throw new Error("workerArgs に NUL 文字は使えない");
  const out: string[] = [];
  let cur = "";
  // 今の引数が始まっているか（`''` だけの空の引数も 1 つと数える）
  let started = false;
  let quote: "'" | '"' | null = null;
  for (const ch of text) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (started) out.push(cur);
      cur = "";
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (quote !== null) throw new Error(`workerArgs の引用符（${quote}）が閉じていない`);
  if (started) out.push(cur);
  return out;
}

/** 分けられるか（設定の保存の検査）。分けられなければ理由の文、分けられれば undefined。 */
export function workerArgsIssue(text: string): string | undefined {
  try {
    splitWorkerArgs(text);
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * center 共通の設定の値から launch の `workerArgs` を作る。文字でない・空・空白だけなら undefined（launch に項目を載せない）。
 * 分けられない値（設定 file を直接書いて引用符が閉じていない等）は投げる（launch を送らない）: 書いた引数と違う引数で worker を起こさない。値は文に含めない。
 */
export function launchWorkerArgsOf(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined;
  let args: string[];
  try {
    args = splitWorkerArgs(value);
  } catch (e) {
    throw new Error(`launch を送れない: center 共通の設定の workerArgs（worker の claude に足す引数）を引数に分けられない（${e instanceof Error ? e.message : String(e)}）。設定の画面で直す`);
  }
  return args.length > 0 ? args : undefined;
}
