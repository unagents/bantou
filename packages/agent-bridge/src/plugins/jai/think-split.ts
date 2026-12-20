/**
 * JAI の文（text.delta）から、思考（think タグで囲まれた部分）を分ける。SDK に思考用の event は無く、タグは本文に混ざって届く。
 *   - タグは複数の delta に割れて届く事がある。タグの頭かも知れない末尾は、次の文が来るまで持つ。
 *   - 入れ子は深さで数える。閉じだけ余ったタグは捨てる。閉じ忘れは end() で閉じる。
 *   - 出す物: open（思考の始まり）・thinking（思考の文）・close（思考の終わり）・text（本文）。タグ自体は出さない。
 *   - 大文字と小文字は区別しない。名前の違うタグ（think で始まる別の名前など）は本文のまま。
 */
// この file にタグをそのまま書かない（JAI の session がこの file を読むと、タグが思考の区切りとして働く）
const OPEN = "<" + "think>";
const CLOSE = "<" + "/think>";

export type ThinkPiece = { kind: "text"; text: string } | { kind: "thinking"; text: string } | { kind: "open" } | { kind: "close" };

export type ThinkSplitter = {
  /** 届いた文を分ける。 */
  push(text: string): ThinkPiece[];
  /** 文の区切り（turn・道具・run の終わり）。持っていた末尾を出し、閉じていない思考を閉じる。 */
  end(): ThinkPiece[];
};

export function createThinkSplitter(): ThinkSplitter {
  let depth = 0;
  /** タグの頭かも知れない末尾。 */
  let held = "";

  function scan(input: string, last: boolean): ThinkPiece[] {
    const out: ThinkPiece[] = [];
    const body = (text: string) => {
      if (text === "") return;
      const kind = depth > 0 ? "thinking" : "text";
      const prev = out[out.length - 1];
      if (prev && prev.kind === kind) prev.text += text;
      else out.push({ kind, text });
    };
    held = "";
    let from = 0;
    for (;;) {
      const lt = input.indexOf("<", from);
      if (lt < 0) {
        body(input.slice(from));
        return out;
      }
      body(input.slice(from, lt));
      const rest = input.slice(lt, lt + CLOSE.length).toLowerCase();
      if (rest.startsWith(OPEN)) {
        if (depth++ === 0) out.push({ kind: "open" });
        from = lt + OPEN.length;
      } else if (rest.startsWith(CLOSE)) {
        if (depth > 0 && --depth === 0) out.push({ kind: "close" });
        from = lt + CLOSE.length;
      } else if (!last && (OPEN.startsWith(rest) || CLOSE.startsWith(rest))) {
        held = input.slice(lt);
        return out;
      } else {
        body("<");
        from = lt + 1;
      }
    }
  }

  return {
    push: (text) => scan(held + text, false),
    end() {
      const out = scan(held, true);
      if (depth > 0) {
        depth = 0;
        out.push({ kind: "close" });
      }
      return out;
    },
  };
}
