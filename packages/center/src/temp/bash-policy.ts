// 一時チャットの Bash 判定（純関数・依存なし）。
// command の文字列を受け、allow（読むだけと全部確定）/ deny（変えると分かる）/ ask（分からない）を返す。
// 方針: 許可リスト。構文を静的に確定でき、出て来る全 command が読むだけの時だけ allow。例外は投げない（fail closed）。
// 注意: 文字列の判定だけ。command は実行しない。

export type Decision = "allow" | "deny" | "ask";
export interface PolicyResult {
  decision: Decision;
  reason: string;
  commands: string[];
}

interface V {
  d: Decision;
  r: string;
}

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join as pjoin, resolve as presolve, sep as psep } from "node:path";
import { checkPath, type PathPolicyOptions } from "./path-policy.js";

let CTX: PathPolicyOptions = {};

const RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };
const NEXT = "変える作業はできません。main に頼む時は、その旨を伝えてください。";
const OK: V = { d: "allow", r: "読むだけの command です" };
const D = (m: string): V => ({ d: "deny", r: `${m}。${NEXT}` });
const A = (m: string): V => ({ d: "ask", r: m });
const worse = (a: V, b: V): V => (RANK[b.d] > RANK[a.d] ? b : a);

const MAX_DEPTH = 6;
const MAX_LEN = 200_000;

interface Word {
  t: string; // 引用符を外した本文（展開は \u0001）
  raw: string;
  dyn: boolean; // 変数・command 置換・brace 展開などで中身が決まらない
  glob: boolean;
  quoted: boolean;
  assign: string | null; // 先頭が NAME= の時の NAME
}
interface Redir {
  op: string;
  fd: string;
  target: Word;
}
interface Cmd {
  words: Word[];
  assigns: Word[];
  redirs: Redir[];
  afterPipe: boolean;
}
type Tok = { k: "w"; w: Word } | { k: "op"; v: string } | { k: "r"; op: string; fd: string };
interface X {
  cwd: string | null; // cd で固定した基準（静的に決まる時）
  unk: boolean; // cd の先が決まらない
  prevSecret: boolean; // 直前の段が秘密の場所か /proc を含む
  piped: boolean; // この段に pipe で渡る前の段が秘密の場所か /proc を含む
}
interface St {
  depth: number;
  cmds: string[];
  remote: boolean;
  x: X;
}
interface Acc {
  v: V;
  complex: boolean;
}

class Fail extends Error {}
const PH = "\u0001";
const DYNW: Word = { t: PH, raw: PH, dyn: true, glob: false, quoted: false, assign: null };

// ---------------------------------------------------------------- 字句

function findParen(s: string, open: number): number {
  let depth = 0;
  let j = open;
  const n = s.length;
  while (j < n) {
    const c = s[j];
    if (c === "\\") j += 2;
    else if (c === "'") {
      const e = s.indexOf("'", j + 1);
      if (e < 0) return -1;
      j = e + 1;
    } else if (c === '"') {
      j++;
      for (;;) {
        if (j >= n) return -1;
        const d = s[j];
        if (d === "\\") j += 2;
        else if (d === '"') {
          j++;
          break;
        } else if (d === "$" && s[j + 1] === "(") {
          const m = findParen(s, j + 1);
          if (m < 0) return -1;
          j = m + 1;
        } else if (d === "`") {
          const e = findTick(s, j);
          if (e < 0) return -1;
          j = e + 1;
        } else j++;
      }
    } else if (c === "`") {
      const e = findTick(s, j);
      if (e < 0) return -1;
      j = e + 1;
    } else if (c === "(") {
      depth++;
      j++;
    } else if (c === ")") {
      depth--;
      if (depth === 0) return j;
      j++;
    } else j++;
  }
  return -1;
}
function findTick(s: string, open: number): number {
  let j = open + 1;
  while (j < s.length) {
    if (s[j] === "\\") j += 2;
    else if (s[j] === "`") return j;
    else j++;
  }
  return -1;
}
function findBrace(s: string, open: number): number {
  let depth = 0;
  let j = open;
  while (j < s.length) {
    const c = s[j];
    if (c === "\\") j += 2;
    else if (c === "'") {
      const e = s.indexOf("'", j + 1);
      if (e < 0) return -1;
      j = e + 1;
    } else if (c === '"') {
      j++;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      j++;
    } else if (c === "$" && s[j + 1] === "(") {
      const m = findParen(s, j + 1);
      if (m < 0) return -1;
      j = m + 1;
    } else if (c === "{") {
      depth++;
      j++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return j;
      j++;
    } else j++;
  }
  return -1;
}

function sub(code: string, st: St, a: Acc): void {
  a.complex = true;
  if (st.depth + 1 > MAX_DEPTH) {
    a.v = worse(a.v, A("入れ子が深すぎて解析できません"));
    return;
  }
  const r = analyze(code, { ...st, depth: st.depth + 1 });
  a.v = worse(a.v, r.v);
}

// "…" の中・heredoc の本文・${…} の中にある展開（実行される物）を取り出して判定する。
function scanExpansions(text: string, st: St, a: Acc): void {
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") i += 2;
    else if (c === "$") i = dollar(text, i, st, a).next;
    else if (c === "`") i = tick(text, i, st, a);
    else i++;
  }
}
function tick(s: string, i: number, st: St, a: Acc): number {
  const e = findTick(s, i);
  if (e < 0) throw new Fail("backtick");
  const inner = s.slice(i + 1, e).replace(/\\([`$\\])/g, "$1");
  sub(inner, st, a);
  return e + 1;
}

const secretVar = (n: string): boolean => /^BANTOU_/i.test(n) || /(TOKEN|SECRET|PASSW|KEY)/i.test(n);
const FIXW = "[\\w./ *?,:+=~-]*";
const SAFE_PARAM = new RegExp(`^(#?[A-Za-z_]\\w*|[?$#]|[A-Za-z_]\\w*(:-|%%?|##?)${FIXW})$`);
const ARITH_OK = /^[\d\s+\-*/%()<>=!^~?:,.]*$/;
function balanced(x: string): boolean {
  let d = 0;
  for (const c of x) {
    if (c === "(") d++;
    else if (c === ")" && --d < 0) return false;
  }
  return d === 0;
}

// `$` から始まる展開を 1 つ読む。
function dollar(s: string, i: number, st: St, a: Acc): { next: number; dyn: boolean } {
  const c = s[i + 1];
  if (c === "(") {
    const m = findParen(s, i + 1);
    if (m < 0) throw new Fail("$(");
    const inner = s.slice(i + 2, m);
    if (inner.startsWith("(") && inner.endsWith(")")) {
      const expr = inner.slice(1, -1);
      if (ARITH_OK.test(expr) && balanced(expr)) return { next: m + 1, dyn: true };
      a.v = worse(a.v, A("$(( )) は数の固定だけ通す（変数は再評価で command が走る）"));
      a.complex = true;
      return { next: m + 1, dyn: true };
    }
    sub(inner, st, a);
    return { next: m + 1, dyn: true };
  }
  if (c === "{") {
    const m = findBrace(s, i + 1);
    if (m < 0) throw new Fail("${");
    const body = s.slice(i + 2, m);
    const vn = /^[#!]?([A-Za-z_]\w*)/.exec(body);
    if (vn && secretVar(vn[1])) a.v = worse(a.v, A("秘密かもしれない環境変数の展開"));
    if (s[m + 1] === "[") a.v = worse(a.v, A("${…}[…] は zsh の添字"));
    if (!SAFE_PARAM.test(body)) a.v = worse(a.v, A("${…} はこの形だけ通す（再評価・変換で command が走る）"));
    return { next: m + 1, dyn: true };
  }
  if (c === "[") {
    const m = s.indexOf("]", i + 2);
    if (m < 0) throw new Fail("$[");
    a.v = worse(a.v, A("$[ ] は算術として再評価される"));
    return { next: m + 1, dyn: true };
  }
  if (c !== undefined && /[A-Za-z_]/.test(c)) {
    let j = i + 2;
    while (j < s.length && /\w/.test(s[j])) j++;
    if (secretVar(s.slice(i + 1, j))) a.v = worse(a.v, A("秘密かもしれない環境変数の展開"));
    if (s[j] === "[") a.v = worse(a.v, A("$name[…] は zsh の添字（再評価される）"));
    return { next: j, dyn: true };
  }
  if (c !== undefined && /[0-9@*#?\-$!]/.test(c)) {
    if (s[i + 2] === "[") a.v = worse(a.v, A("$n[…] は zsh の添字（再評価される）"));
    return { next: i + 2, dyn: true };
  }
  if (c !== undefined && /[=^~+]/.test(c)) {
    a.v = worse(a.v, A("$= $^ $~ $+ は zsh の展開（語に分かれる・glob になる）"));
    return { next: i + 2, dyn: true };
  }
  return { next: i + 1, dyn: false };
}

function ansiC(body: string): string {
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|c.|.)/gs, (_m, e: string) => {
    const k = e[0];
    if (k === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
    if (k === "u" || k === "U") return String.fromCodePoint(Math.min(parseInt(e.slice(1), 16), 0x10ffff));
    if (/[0-7]/.test(k)) return String.fromCharCode(parseInt(e, 8) & 255);
    if (k === "c") return String.fromCharCode(e.charCodeAt(1) & 31);
    const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" };
    return map[k] ?? e;
  });
}

const OPS3 = [";;&"];
const OPS2 = [";;", ";&", "&&", "||", "|&", "(("];
const REDIR_RE = /(\d*)(&>>|>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/y;

function tokenize(s: string, st: St, a: Acc): Tok[] {
  const toks: Tok[] = [];
  const n = s.length;
  let i = 0;
  const pending: { delim: string; quoted: boolean; strip: boolean }[] = [];
  let expectHere: { strip: boolean } | null = null;

  const readHeredocs = (): void => {
    for (const h of pending) {
      let body = "";
      while (i < n) {
        const eol = s.indexOf("\n", i);
        const line = s.slice(i, eol < 0 ? n : eol);
        i = eol < 0 ? n : eol + 1;
        if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
        body += line + "\n";
      }
      if (!h.quoted && /[$`]/.test(body)) scanExpansions(body, st, a);
    }
    pending.length = 0;
  };

  while (i < n) {
    const c = s[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === "\\" && s[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (c === "\n") {
      toks.push({ k: "op", v: "\n" });
      i++;
      if (pending.length) readHeredocs();
      continue;
    }
    if (c === "#") {
      const cs = i;
      while (i < n && s[i] !== "\n") i++;
      // 対話の zsh（INTERACTIVE_COMMENTS なし）では # が comment にならない。本文に区切り・展開・引用が在る時は ask
      if (/[;&|<>(){}`$'"\\]/.test(s.slice(cs + 1, i))) a.v = worse(a.v, A("# の comment の中に区切り・展開・引用が在る（zsh では comment にならない事が在る）"));
      continue;
    }
    // 演算子
    if (OPS3.includes(s.slice(i, i + 3))) {
      toks.push({ k: "op", v: s.slice(i, i + 3) });
      i += 3;
      continue;
    }
    if (c === "&" && s[i + 1] === ">") {
      REDIR_RE.lastIndex = i;
      // &> / &>>
      const m = s.startsWith("&>>", i) ? "&>>" : "&>";
      toks.push({ k: "r", op: m, fd: "" });
      i += m.length;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (OPS2.includes(two)) {
      toks.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if (c === "&" && (s[i + 1] === "|" || s[i + 1] === "!")) a.v = worse(a.v, A("&|・&! は zsh の裏流し"));
    if (c === "(" && i > 0 && toks.length > 0 && toks[toks.length - 1].k === "w" && !/[\s;&|(<>]/.test(s[i - 1])) {
      a.v = worse(a.v, A("語に続く括弧（zsh の glob 修飾 *(e:…:)・=(…)・関数の定義）は解析しない"));
      a.complex = true;
    }
    if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      toks.push({ k: "op", v: c });
      i++;
      continue;
    }
    if ((c === "<" || c === ">") && s[i + 1] === "(") {
      // プロセス置換
      const m = findParen(s, i + 1);
      if (m < 0) throw new Fail("<(");
      sub(s.slice(i + 2, m), st, a);
      toks.push({ k: "w", w: { t: PH, raw: s.slice(i, m + 1), dyn: true, glob: false, quoted: false, assign: null } });
      i = m + 1;
      continue;
    }
    if (c === "<" || c === ">" || /\d/.test(c)) {
      REDIR_RE.lastIndex = i;
      const m = REDIR_RE.exec(s);
      if (m && (m[1] === "" || /[<>]/.test(s[i + m[1].length]))) {
        toks.push({ k: "r", op: m[2], fd: m[1] });
        i += m[0].length;
        if (m[2] === "<<" || m[2] === "<<-") {
          a.complex = true;
          expectHere = { strip: m[2] === "<<-" };
        }
        continue;
      }
    }
    // 単語
    const start = i;
    let t = "";
    let unq = "";
    let dyn = false;
    let glob = false;
    let quoted = false;
    while (i < n) {
      const ch = s[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === ";" || ch === "&" || ch === "|" || ch === "(" || ch === ")" || ch === "<" || ch === ">") break;
      if (ch === "\\") {
        if (s[i + 1] === "\n") {
          i += 2;
          continue;
        }
        if (i + 1 < n) {
          t += s[i + 1];
          unq += PH;
          quoted = true;
          i += 2;
        } else {
          t += "\\";
          i++;
        }
      } else if (ch === "'") {
        const e = s.indexOf("'", i + 1);
        if (e < 0) throw new Fail("'");
        t += s.slice(i + 1, e);
        unq += PH;
        quoted = true;
        i = e + 1;
      } else if (ch === '"' || (ch === "$" && s[i + 1] === '"')) {
        if (ch === "$") a.v = worse(a.v, A('$"…" は bash（翻訳）と zsh で読みが違う'));
        quoted = true;
        i += ch === "$" ? 2 : 1;
        let seg = "";
        for (;;) {
          if (i >= n) throw new Fail('"');
          const d = s[i];
          if (d === '"') {
            i++;
            break;
          }
          if (d === "\\") {
            const nx = s[i + 1];
            if (nx === "\n") i += 2;
            else if (nx !== undefined && '$`"\\'.includes(nx)) {
              seg += nx;
              i += 2;
            } else {
              seg += "\\";
              i++;
            }
          } else if (d === "$") {
            const r = dollar(s, i, st, a);
            seg += r.dyn ? PH : "$";
            dyn ||= r.dyn;
            i = r.next;
          } else if (d === "`") {
            i = tick(s, i, st, a);
            seg += PH;
            dyn = true;
          } else {
            seg += d;
            i++;
          }
        }
        t += seg;
        unq += PH;
      } else if (ch === "$" && s[i + 1] === "'") {
        quoted = true;
        let j = i + 2;
        while (j < n && s[j] !== "'") j += s[j] === "\\" ? 2 : 1;
        if (j >= n) throw new Fail("$'");
        if (/\\(?![ntr\\'"])/.test(s.slice(i + 2, j))) a.v = worse(a.v, A("$'…' の escape は bash と zsh で読みが違う物が在る"));
        t += ansiC(s.slice(i + 2, j));
        unq += PH;
        a.complex = true;
        i = j + 1;
      } else if (ch === "$") {
        const r = dollar(s, i, st, a);
        if (r.dyn) {
          t += PH;
          unq += PH;
          dyn = true;
        } else {
          t += "$";
          unq += "$";
        }
        i = r.next;
      } else if (ch === "`") {
        i = tick(s, i, st, a);
        t += PH;
        unq += PH;
        dyn = true;
      } else {
        if (ch === "*" || ch === "?" || ch === "[") glob = true;
        t += ch;
        unq += ch;
        i++;
      }
    }
    if (/\{[^{}]*(,|\.\.)[^{}]*\}/.test(unq)) dyn = true;
    if (t === "[" || t === "[[") glob = false;
    const raw = s.slice(start, i);
    if (/^=[^=~\s]/.test(raw)) a.v = worse(a.v, A("= で始まる語は zsh で command の path に展開される（=(…) も）"));
    if (/^~(\[|\d|=)/.test(raw)) a.v = worse(a.v, A("~[…]・~数・~= は zsh の dir stack・名前つき dir の展開"));
    if (/!(?![=\s]|$)/.test(unq)) a.v = worse(a.v, A("! を含む語は history の展開になり得る"));
    const am = /^([A-Za-z_]\w*)(\[[^\]\s]*\])?\+?=/.exec(raw);
    const w: Word = { t, raw, dyn, glob, quoted, assign: am ? am[1] : null };
    toks.push({ k: "w", w });
    if (expectHere) {
      pending.push({ delim: w.t, quoted: w.quoted, strip: expectHere.strip });
      expectHere = null;
    }
  }
  if (pending.length) readHeredocs();
  return toks;
}

// ---------------------------------------------------------------- 構文（command への分解）

const SKIP_KW = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "fi", "done", "}"]);

function parse(toks: Tok[], st: St, a: Acc): void {
  let words: Word[] = [];
  let assigns: Word[] = [];
  let redirs: Redir[] = [];
  let atStart = true;
  let afterPipe = false;
  let caseDepth = 0;
  let expectPattern = false;
  let patFirst = false;
  let skipHeader = false; // for … の in … ; まで
  let caseHeader = false;
  let dbl = false;
  let dblEnd = false;
  let fnName = false;

  const flush = (): void => {
    if (words.length || assigns.length || redirs.length) {
      const r = evalCmd({ words, assigns, redirs, afterPipe }, st, a);
      a.v = worse(a.v, r);
    }
    words = [];
    assigns = [];
    redirs = [];
    atStart = true;
    afterPipe = false;
  };

  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i];
    if (dbl) {
      if (tk.k === "w") {
        words.push(tk.w);
        if (tk.w.t === "]]" && !tk.w.quoted) {
          dbl = false;
          dblEnd = true;
        }
      } else if (tk.k === "r") i++;
      continue;
    }
    if (dblEnd) {
      dblEnd = false;
      if (tk.k === "w" || (tk.k === "op" && tk.v === "(")) a.v = worse(a.v, A("]] の後に語が続く（zsh はそれを本体として走らせる）"));
    }
    if (tk.k === "r") {
      const nx = toks[i + 1];
      if (!nx || nx.k !== "w") throw new Fail("redirect");
      i++;
      if (!skipHeader && !caseHeader && !expectPattern) redirs.push({ op: tk.op, fd: tk.fd, target: nx.w });
      continue;
    }
    if (tk.k === "op") {
      const v = tk.v;
      if (v === "((") {
        a.v = worse(a.v, A("算術文 (( )) は解析しません"));
        a.complex = true;
        flush();
        continue;
      }
      if (expectPattern) {
        if (v === ")") {
          expectPattern = false;
          atStart = true;
        }
        patFirst = false;
        continue;
      }
      if (v === "(") {
        a.complex = true;
        if (skipHeader) a.v = worse(a.v, A("for x (…) cmd は zsh の短い形（本体が読めない）"));
        const nx = toks[i + 1];
        if (!atStart && words.length === 1 && nx && nx.k === "op" && nx.v === ")") {
          // 関数定義 name ( )。本体は後で読む。fork bomb などがあり得るので ask。
          a.v = worse(a.v, A("関数の定義は解析しません（再帰して増え続ける形があり得る）"));
          words = [];
          atStart = true;
          i++;
          continue;
        }
        if (fnName) continue;
        flush();
        continue;
      }
      if (v === ")") {
        if (fnName) {
          fnName = false;
          continue;
        }
        a.complex = true;
        flush();
        continue;
      }
      skipHeader = false;
      if (caseHeader) continue;
      if (v === ";;" || v === ";&" || v === ";;&") {
        flush();
        if (caseDepth > 0) {
          expectPattern = true;
          patFirst = true;
        }
        continue;
      }
      if (v === "&") a.v = worse(a.v, A("& は裏で流す（終わらない・残る可能性）"));
      if (v === "&" || v === "|&") a.complex = true;
      flush();
      if (v === "|" || v === "|&") afterPipe = true;
      continue;
    }
    // 単語
    const w = tk.w;
    if (skipHeader) continue;
    if (caseHeader) {
      if (w.t === "in" && !w.quoted) {
        caseHeader = false;
        caseDepth++;
        expectPattern = true;
        patFirst = true;
      }
      continue;
    }
    if (expectPattern) {
      if (patFirst && w.t === "esac" && !w.quoted) {
        expectPattern = false;
        caseDepth--;
      }
      patFirst = false;
      continue;
    }
    if (fnName) {
      fnName = false;
      continue;
    }
    if (atStart && !w.quoted && !w.dyn) {
      const k = w.t;
      if (k === "while" || k === "until") {
        const cond: string[] = [];
        for (let j = i + 1; j < toks.length; j++) {
          const q = toks[j];
          if (q.k !== "w") break;
          cond.push(q.w.t);
        }
        const c0 = ((cond[0] === "!" ? cond[1] : cond[0]) ?? "").split("/").pop();
        const neg = cond[0] === "!";
        const forever = k === "while" ? (!neg && /^(true|:|yes|sleep)$/.test(c0 ?? "")) || (neg && c0 === "false") : (!neg && c0 === "false") || (neg && /^(true|:)$/.test(c0 ?? ""));
        if (forever || /^\[+$/.test(c0 ?? "") && cond.slice(1).every((x) => /^(\d+|-eq|-ne|=|==|!=|\])$/.test(x)) && cond[1] === "1" && cond[2] === "]") a.v = worse(a.v, A(`${k} ${cond.join(" ")} は終わらない loop`));
      }
      if (SKIP_KW.has(k)) {
        if (k !== "fi" && k !== "done" && k !== "}") a.complex = true;
        else a.complex = true;
        continue;
      }
      if (k === "always") a.v = worse(a.v, A("always は zsh の構文（後ろの block が必ず走る）"));
      if (k === "repeat" || k === "foreach") a.v = worse(a.v, A(`${k} は zsh の構文`));
      if (k === "esac" && caseDepth > 0) {
        caseDepth--;
        continue;
      }
      if (k === "for") {
        a.complex = true;
        skipHeader = true;
        continue;
      }
      if (k === "select" || k === "coproc") {
        a.v = worse(a.v, A(`${k} は解析しません`));
        a.complex = true;
        skipHeader = true;
        continue;
      }
      if (k === "case") {
        a.complex = true;
        caseHeader = true;
        continue;
      }
      if (k === "function") {
        a.v = worse(a.v, A("関数の定義は解析しません（再帰して増え続ける形があり得る）"));
        a.complex = true;
        fnName = true;
        continue;
      }
      if (k === "[[") {
        dbl = true;
        words.push(w);
        atStart = false;
        continue;
      }
    }
    if (!atStart && w.t === "}" && !w.quoted) a.v = worse(a.v, A("command の途中の } は zsh では block の閉じになり得る"));
    if (atStart && w.assign) {
      assigns.push(w);
      continue;
    }
    words.push(w);
    atStart = false;
  }
  if (dbl) throw new Fail("[[");
  flush();
}

// ---------------------------------------------------------------- 解析の入口（再帰）

function crude(code: string): V | null {
  if (/(^|[^\w.-])(rm|rmdir|mv|cp|touch|mkdir|dd|chmod|chown|kill|pkill|killall|sudo|tee|truncate|ln|shred|mkfs)(?=[^\w.-]|$)/.test(code)) {
    return D("解析できない構文の中に変える command が見える");
  }
  return null;
}

function analyze(code: string, st: St): { v: V; complex: boolean } {
  const a: Acc = { v: OK, complex: false };
  try {
    if (code.length > MAX_LEN) return { v: A("command が長すぎて解析できません"), complex: true };
    const toks = tokenize(code, st, a);
    parse(toks, st, a);
  } catch (e) {
    a.complex = true;
    const c = crude(code);
    a.v = worse(a.v, c ?? A(e instanceof Fail ? "構文を解析できませんでした" : "解析中に問題が起きました"));
  }
  return { v: a.v, complex: a.complex };
}

// ---------------------------------------------------------------- 個別の判定

const DANGER_ENV =
  /^(PATH|LD_\w*|DYLD_\w*|BASH_ENV|ENV|GIT_\w*|PAGER|MANPAGER|EDITOR|VISUAL|LESS\w*|IFS|SHELL|PS4|PS1|PROMPT_COMMAND|CDPATH|BASH_FUNC_\w*|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL5?OPT|PERL5LIB|RUBYOPT|RUBYLIB|SSH_ASKPASS|HOME|XDG_\w*|TMPDIR|MANOPT|BROWSER|FCEDIT|GCONV_PATH|LOCPATH|NLSPATH|HOSTALIASES|TERMINFO|TERMCAP)$/;
const BENIGN_ENV = new Set(["LANG", "LANGUAGE", "TZ", "COLUMNS", "LINES", "NO_COLOR", "TERM", "LC_ALL", "LC_CTYPE", "CLICOLOR", "FORCE_COLOR", "CI"]);

const SECRET_RES: RegExp[] = [
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519|xmss)[\w-]*$/,
  /(^|\/)\.ssh\/(?!known_hosts|config$)(?![^/]*\.pub$)/,
  /(^|\/)\.env(rc|\.[\w.-]+)?$/,
  /\.env$/,
  /(^|\/)\.envrc$/,
  /terraform\.tfstate/,
  /\.tfvars(\.json)?$/,
  /kubeconfig/i,
  /(^|\/)\.htpasswd$/,
  /(^|\/)wp-config\.php$/,
  /(^|\/)secrets?\.[^/]*$/i,
  /(^|\/)service[-_]?account[^/]*\.json$/i,
  /(^|\/)[^/]*token[^/]*\.txt$/i,
  /(^|\/)api[_-]?keys?/i,
  /(^|\/)\.git\/config$/,
  /(^|\/)\.git-credentials$/,
  /credentials?/i,
  /\.(pem|p12|pfx|jks|keystore)$/i,
  /(^|\/)\.(netrc|pgpass|git-credentials|npmrc|pypirc|aws\/|gnupg|kube\/config|docker\/config\.json)/,
  /\/etc\/(shadow|gshadow|sudoers)/,
  /private[_-]?key/i,
  /(^|\/)\.config\/gh\/hosts\.yml$/,
  /(^|\/)\.claude\.json$/,
  /(^|\/)\.(bash|zsh|sh|fish|ash|dash|ksh|python|node_repl|mysql|psql|sqlite|rediscli)_?history$/,
  /(^|\/)\.z?history$/,
  /(^|\/)fish_history$/,
  /\/etc\/ssh\/ssh_host_[\w-]*_key$/,
  /\.key$/i,
  /(^|\/)id_[^/]*$/,
  /(^|\/)\.(npmrc|netrc|pgpass)$/,
  /(^|\/)\.aws\/credentials$/,
  /(^|\/)\.kube\/config$/,
];
const HIDDEN_SAMPLES = [".env", ".envrc", ".env.local", ".env.production", ".netrc", ".npmrc", ".pgpass", ".pypirc", ".htpasswd", ".git-credentials", ".bash_history", ".zsh_history", ".ssh", ".aws", ".gnupg", ".kube", ".claude.json", ".config"];
/** `.e*` のように、隠し file の名前に当たり得る glob が秘密の名前に当たるか */
function hiddenGlobHitsSecret(t: string): boolean {
  const base = t.split("/").pop() ?? "";
  if (!base.startsWith(".") || !/[*?[]/.test(base)) return false;
  let out = "";
  for (let i = 0; i < base.length; i++) {
    const c = base[i];
    if (c === "*") out += ".*";
    else if (c === "?") out += ".";
    else if (c === "[") {
      const e = base.indexOf("]", i + 2);
      if (e < 0) out += "\\[";
      else {
        out += "[" + base.slice(i + 1, e).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
        i = e;
      }
    } else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  try {
    const re = new RegExp("^" + out + "$");
    return HIDDEN_SAMPLES.some((x) => re.test(x));
  } catch {
    return true;
  }
}
export function isSecretPath(t: string): boolean {
  if (/^(\.env)\.(example|sample|template|dist)$/.test(t.split("/").pop() ?? "")) return false;
  if (/\.pub$/.test(t)) return false;
  if (hiddenGlobHitsSecret(t)) return true;
  return SECRET_RES.some((r) => r.test(t));
}

function checkRedirect(r: Redir): V {
  const t = r.target;
  const op = r.op;
  if (op === "<" || op === "<<" || op === "<<<" || op === "<<-") return OK;
  if (op === "<&") return OK;
  if (op === ">&" && !t.dyn && (/^\d+$/.test(t.t) || t.t === "-")) return OK;
  if (t.dyn) return D("redirect の先が決まらない書き込み");
  if (t.t === "/dev/null" || t.t === "/dev/stdout" || t.t === "/dev/stderr") return OK;
  return D(`file への書き込み（${op} ${t.t}）`);
}

function assignRisky(w: Word): boolean {
  const eq = w.raw.indexOf("=");
  if (/\[/.test(w.raw.slice(0, eq < 0 ? 0 : eq))) return true;
  const eqt = w.t.indexOf("=");
  return /\$\(|`|\[|@/.test(eqt < 0 ? w.t : w.t.slice(eqt + 1));
}

const NUM_SPECIAL = /^(RANDOM|SECONDS|COLUMNS|LINES|HISTSIZE|SAVEHIST|LISTMAX|KEYTIMEOUT|SHLVL|FUNCNEST|UID|EUID|GID|EGID|ERRNO|OPTIND|MAILCHECK|TMOUT|TRY_BLOCK_ERROR|BAUD|HISTFILESIZE|LINENO|PPID|OPTERR|REPORTTIME|DIRSTACKSIZE|LOGCHECK|WATCHFMT_NUM|TTYIDLE|COMP_CWORD|COMP_POINT|BASHPID|EPOCHSECONDS|COPROC_PID|HISTCMD|MATCH|MBEGIN|MEND|ZSH_SUBSHELL|CHILD_MAX)$/;
const SPECIAL_NAMES = new Set(
  ("argv path fpath cdpath manpath mailpath module_path psvar watch fignore histchars mail prompt status pipestatus aliases galiases saliases functions commands dis_aliases dis_galiases dis_saliases dis_functions dis_functions_source dis_reswords dis_patchars options parameters modules builtins reswords patchars history historywords dirstack nameddirs userdirs signals jobtexts jobstates jobdirs funcstack functrace funcsourcetrace funcfiletrace precmd_functions chpwd_functions preexec_functions periodic_functions zshaddhistory_functions zshexit_functions zsh_eval_context termcap terminfo langinfo mapfile errnos sysparams zsh_scheduled_events epochtime reply compstate comppostfuncs keymaps widgets match mbegin mend " +
    "PATH IFS ENV BASH_ENV ZDOTDIR FPATH CDPATH PS1 PS2 PS3 PS4 RPS1 RPS2 RPROMPT RPROMPT2 PROMPT SPROMPT NULLCMD READNULLCMD WORDCHARS FIGNORE GLOBIGNORE SHELLOPTS BASHOPTS POSIXLY_CORRECT PROMPT_COMMAND PROMPT_DIRTRIM HISTFILE HISTCONTROL HISTIGNORE HISTTIMEFORMAT HISTCHARS MAIL MAILPATH MANPATH TIMEFMT WATCH WATCHFMT TMPPREFIX LISTPROMPT MENUPROMPT MENUSCAN ARGV0 REPLY OLDPWD PWD HOME SHELL TERM TERMINFO TERMCAP DISPLAY CORRECT_IGNORE CORRECT_IGNORE_FILE COMPREPLY COMP_WORDS COMP_LINE FCEDIT EDITOR VISUAL PAGER LANG LANGUAGE TZ _ INPUTRC TIMEFORMAT AUTO_RESUME EXECIGNORE MAILCHECK_FILE ZLE_LINE_ABORTED ZLE_REMOVE_SUFFIX_CHARS ZLE_SPACE_SUFFIX_CHARS ZLS_COLORS ZSH_ARGZERO ZSH_NAME ZSH_VERSION ZSH_PATCHLEVEL ZSH_EXECUTION_STRING ZSH_DEBUG_CMD ZSH_HIGHLIGHT_STYLES").split(" "),
);
/** shell が意味を持たせている名前への代入。数の変数は数の固定だけ、ほかの特別な名前は ask。意味の無い普通の名前だけが素通り。 */
function specialAssign(name: string, w: Word): V | null {
  if (NUM_SPECIAL.test(name)) {
    const eq = w.t.indexOf("=");
    const val = eq < 0 ? "" : w.t.slice(eq + 1);
    if (w.dyn || !/^\d+$/.test(val)) return A(`${name} は shell が意味を持たせる数の変数（数の固定だけ通す。式として読まれる）`);
    return null;
  }
  if (SPECIAL_NAMES.has(name) || /^(BASH_|BASH\w*|COMP\w*|PROMPT|RPS|TRAP|ZSH_|ZLE|LC_|HIST|ZSH|LD_|DYLD_|GIT_)/.test(name) || /^(TRAP|precmd|preexec|chpwd|zsh_)/.test(name)) {
    if (DANGER_ENV.test(name) || name === "GIT_SSH_COMMAND") return null; // 後ろの規則が deny / ask にする
    if (BENIGN_ENV.has(name)) return null;
    return A(`${name} は shell が意味を持たせる名前への代入`);
  }
  return null;
}

function evalCmd(c: Cmd, st: St, a: Acc): V {
  let v = OK;
  const text = [...c.assigns, ...c.words].map((w) => w.raw).join(" ");
  if (text) st.cmds.push(text);
  for (const r of c.redirs) {
    v = worse(v, checkRedirect(r));
    if (!r.target.dyn && isSecretPath(r.target.t) && r.op !== ">") v = worse(v, A("秘密の file を読む可能性"));
  }
  for (const w of c.assigns) {
    const name = w.assign ?? "";
    const sp = specialAssign(name, w);
    if (sp) v = worse(v, sp);
    if (assignRisky(w)) v = worse(v, A("代入に添字・$( ・` ・@ が固定で入る（再評価で command が走る）"));
    if (name === "IFS" && c.words[0]?.t === "read") continue;
    if (name === "GIT_SSH_COMMAND") v = worse(v, A("GIT_SSH_COMMAND は実行を変える"));
    else if (DANGER_ENV.test(name)) v = worse(v, D(`環境変数 ${name} の設定は command の実行を変える`));
    else if (c.words.length > 0 && !BENIGN_ENV.has(name)) v = worse(v, A(`環境変数 ${name} の前置きは影響が分からない`));
  }
  for (const r of c.redirs) {
    if (/\/dev\/(tcp|udp)\//.test(r.target.t)) v = worse(v, A("/dev/tcp・/dev/udp は外へ接続する"));
    if (r.op === "<" || r.op === "<>") v = worse(v, pathWord(r.target, true, st));
  }
  for (const w of [...c.assigns, ...c.words]) if (/\/dev\/(tcp|udp)(\/|$)/.test(w.t)) v = worse(v, A("/dev/tcp・/dev/udp は外へ接続する"));
  for (const w of [...c.assigns, ...c.words, ...c.redirs.map((r) => r.target)]) {
    if (!w.dyn || w.t.replace(/\u0001/g, "") !== "") if (BIG_DEV.test(w.t)) v = worse(v, A("終わらない・巨大な device を読む可能性"));
  }
  st.x.piped = c.afterPipe && st.x.prevSecret;
  const here = [...c.assigns, ...c.words, ...c.redirs.map((r) => r.target)].some((w) => secretPlaceWord(w)) || (st.x.cwd !== null && SECRET_PLACE.test(st.x.cwd + "/")) || (c.afterPipe && st.x.prevSecret);
  if (c.words.length === 0) {
    st.x.prevSecret = here;
    return v;
  }
  const cdv = cdTrack(c, st);
  if (cdv) v = worse(v, cdv);
  const isSsh = /^(ssh)$/.test(c.words[0]?.t ?? "");
  for (let i = 0; i < c.words.length; i++) {
    const w = c.words[i];
    if (isSsh && (c.words[i - 1]?.t === "-i" || /^-i./.test(w.t))) continue;
    if (!w.dyn && isSecretPath(w.t)) v = worse(v, A("秘密の file を読む可能性"));
  }
  void a;
  const out = worse(v, evalWords(c.words, st, c.afterPipe));
  st.x.prevSecret = here;
  return out;
}

const BIG_DEV = /\/dev\/(zero|u?random|full|mem|kmem|port|kmsg|sd[a-z]|nvme|vd[a-z]|hd[a-z]|xvd|mmcblk|loop|dm-|mapper|md\d|sr\d|disk\/|sd\*|sd\?)|\/proc\/kcore|\/dev\/(sd|vd|hd)\*/;
const SECRET_PLACE = /(^|\/)\.(ssh|aws|gnupg|kube)(\/|$)|(^|\/)\.config\/gh(\/|$)|^\/proc(\/|$)|\/proc\/|^\/etc\/(shadow|gshadow|sudoers|ssh)(\/|$)|(^|\/)\.claude(\/|\.json|$)|\.git-credentials|(^|\/)\.netrc|(^|\/)\.pgpass|(^|\/)\.npmrc|id_(rsa|dsa|ecdsa|ed25519)|_history$|\/dev\/(fd|stdin|stdout|stderr)(\/|$)/;
function secretPlaceWord(w: Word): boolean {
  const t = w.t.replace(/\u0001/g, "*");
  if (SECRET_PLACE.test(t) || isSecretPath(t)) return true;
  return false;
}
function homeExpand(t: string): string {
  return t === "~" || t.startsWith("~/") ? pjoin(homedir(), t.slice(1)) : t;
}
function effCwd(st: St): string {
  return st.x.cwd ?? CTX.cwd ?? process.cwd();
}
/** cd の先を追う。固定ならそれ以降の相対 path の基準にする。固定でなければ後ろの相対 path を ask にする。 */
function cdTrack(c: Cmd, st: St): V | null {
  if (c.words[0]?.t !== "cd" || c.words[0].dyn) return null;
  const rest = c.words.slice(1).filter((w) => !(!w.dyn && /^-[LPe@]+$/.test(w.t)));
  const target = rest[0];
  if (st.remote) {
    st.x.unk = true;
    return null;
  }
  if (rest.length === 0) {
    st.x.cwd = homedir();
    return null;
  }
  if (rest.length > 1 || target.dyn || target.glob || target.t === "-" || target.t === "--" || target.t.startsWith("-")) {
    st.x.unk = true;
    return null;
  }
  const abs = presolve(effCwd(st), homeExpand(target.t));
  try {
    st.x.cwd = realpathSync(abs);
  } catch {
    st.x.cwd = abs;
  }
  st.x.unk = false;
  const pv = pathWord(mkWord(abs), true, st);
  if (pv.d !== "allow") return pv;
  if (SECRET_PLACE.test(abs + "/") || SECRET_PLACE.test(st.x.cwd + "/")) return A("cd の先が秘密の場所か /proc");
  return null;
}

const ZSH_PRECMD = new Set(["noglob", "nocorrect", "command", "builtin", "exec", "-", "coproc", "autoload", "zmodload", "zle", "bindkey", "sched", "add-zsh-hook", "precmd", "chpwd", "preexec", "periodic", "print", "vared", "emulate", "setopt", "unsetopt", "alias", "unalias", "typeset", "declare", "local", "integer", "float", "functions", "hash", "rehash", "unhash", "limit", "ulimit", "fc", "r", "zcompile", "zparseopts", "zstyle", "compdef", "compinit"]);
/** 危ない option（書く・送る・実行する）が無い読むだけの command。これらは option の位置の展開を通す。 */
const NO_DANGER_OPT = new Set(
  ("ls cat head wc grep egrep fgrep echo pwd whoami id groups logname uname hostid uptime df du free ps pgrep pidof pstree stat readlink realpath basename dirname which type whereis cut tr tac rev nl column fold expand unexpand paste join comm diff cmp " +
    "md5 shasum md5sum sha1sum sha256sum sha512sum sha224sum sha384sum cksum b2sum base64 od hexdump strings seq true false : sleep nproc arch locale test [ [[ cd dirs exit return break continue shift jobs getopts zgrep zcat gzcat bzcat xzcat zstdcat uniq printenv").split(" "),
);
/** 引数の先頭が展開・glob で、- で始まり得るか。 */
const leadsUnfixed = (w: Word): boolean => (w.dyn || w.glob) && /^[\u0001{*?[]/.test(w.t);
/** option の位置（-- より前）に、先頭が決まらない語が在り、その command に危ない option が在る時、その語。printf は先頭の引数だけを見る。 */
function unfixedOptionWord(name: string, args: Word[]): Word | undefined {
  if (name === "printf") {
    const f = args[0];
    return f && leadsUnfixed(f) ? f : undefined;
  }
  if (NO_DANGER_OPT.has(name)) return undefined;
  for (let ai = 0; ai < args.length; ai++) {
    const w = args[ai];
    if (!w.dyn && !w.glob && w.t === "--") return undefined;
    // jq: 固定の program の後ろの、最後の引用された展開 1 つは、-f -L などが取る相手が無く file として読まれるだけ
    if (name === "jq" && w.dyn && !w.glob && w.quoted && ai === args.length - 1 && args.slice(0, ai).some((x) => !x.dyn && !x.glob && !x.t.startsWith("-"))) continue;
    if (leadsUnfixed(w)) return w;
  }
  return undefined;
}

type Rule = (args: Word[], ctx: { st: St; afterPipe: boolean; name: string }) => V;

function evalWords(words: Word[], st: St, afterPipe: boolean): V {
  const nameW = words[0];
  if (!nameW) return OK;
  if (nameW.dyn || nameW.glob) return A("command 名が静的に決まらない");
  let name = nameW.t;
  const m = /^(?:\/usr\/local|\/usr|\/opt\/homebrew)?\/(?:s?bin)\/([^/]+)$/.exec(name);
  if (m) name = m[1];
  else if (name.includes("/")) return A(`path 指定の command（${name}）は中身が分からない`);
  if (ZSH_PRECMD.has(name)) return A(`「${name}」は zsh の precommand（後ろの command を別の形で走らせる）`);
  const rule = RULES[name];
  if (!rule) return A(`「${name}」は判定表に無い command`);
  const lead = unfixedOptionWord(name, words.slice(1)) ? A(`${name} の option の位置に展開が来る（値が - で始まると意味が変わる）`) : OK;
  try {
    const r = worse(rule(words.slice(1), { st, afterPipe, name }), lead);
    if (r.d !== "allow" || r === OKX) return worse(r, extraGate(name, words.slice(1), st));
    return worse(worse(r, optGate(name, words.slice(1))), extraGate(name, words.slice(1), st));
  } catch {
    return A("判定中に問題が起きました");
  }
}

// -- option の解析
interface Opt {
  f: string;
  v?: string;
}
interface Parsed {
  opts: Opt[];
  pos: Word[];
  dyn: boolean;
}
function parseOpts(args: Word[], shortVal = "", longVal: string[] = [], stopAtPos = false): Parsed {
  const opts: Opt[] = [];
  const pos: Word[] = [];
  let dyn = false;
  let end = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    const t = w.t;
    if (w.dyn) dyn = true;
    if (end || !t.startsWith("-") || t === "-" || w.dyn) {
      pos.push(w);
      if (stopAtPos && !end && !(t.startsWith("-") && !w.dyn && t !== "-")) {
        for (let j = i + 1; j < args.length; j++) {
          pos.push(args[j]);
          if (args[j].dyn) dyn = true;
        }
        break;
      }
      continue;
    }
    if (t === "--") {
      end = true;
      continue;
    }
    if (t.startsWith("--")) {
      const eq = t.indexOf("=");
      if (eq > 0) opts.push({ f: t.slice(0, eq), v: t.slice(eq + 1) });
      else if (longVal.includes(t)) {
        const nx = args[i + 1];
        if (nx?.dyn) dyn = true;
        opts.push({ f: t, v: nx?.t });
        i++;
      } else opts.push({ f: t });
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (shortVal.includes(ch)) {
        const rest = t.slice(k + 1);
        if (rest) opts.push({ f: "-" + ch, v: rest });
        else {
          const nx = args[i + 1];
          if (nx?.dyn) dyn = true;
          opts.push({ f: "-" + ch, v: nx?.t });
          i++;
        }
        break;
      }
      opts.push({ f: "-" + ch });
    }
  }
  return { opts, pos, dyn };
}
const has = (p: Parsed, ...names: string[]): boolean => p.opts.some((o) => names.includes(o.f));
const anyDyn = (args: Word[]): boolean => args.some((w) => w.dyn);
const texts = (args: Word[]): string[] => args.map((w) => w.t);

// -- 単純な表
const PURE = new Set(
  (
    "ls cat head tail wc grep egrep fgrep echo printf pwd whoami id groups logname date uname hostid uptime df du free ps pgrep pidof pstree " +
    "ss netstat lsof stat file readlink realpath basename dirname which type whereis cut tr tac rev nl column fold expand unexpand paste join comm diff cmp " +
    "md5 shasum md5sum sha1sum sha256sum sha512sum sha224sum sha384sum cksum b2sum base64 od hexdump strings seq true false : test [ [[ sleep tree jq nproc arch getconf locale " +
    "lscpu lsblk lsmod lspci lsusb vmstat iostat mpstat sar w who users last lastb lastlog printenv dig nslookup host traceroute tracepath whois " +
    "findmnt blkid getent zcat gzcat bzcat xzcat zgrep zipinfo lsb_release bc expr factor cd pushd popd dirs exit return break continue shift wait jobs read getopts " +
    "dmesg sysctl ping ip ifconfig top crontab hostname mount fdisk tail uniq xxd sort zstdcat nmcli resolvectl networkctl timedatectl hostnamectl loginctl"
  ).split(" "),
);
const PURE_PLAIN = new Set(
  ("ls cat head wc grep egrep fgrep echo printf pwd whoami id groups logname uname hostid uptime df du free ps pgrep pidof pstree netstat lsof stat file readlink realpath basename dirname which type whereis cut tr tac rev nl column fold expand unexpand paste join comm diff cmp md5 shasum md5sum sha1sum sha256sum sha512sum sha224sum sha384sum cksum b2sum base64 od hexdump strings seq true false : test [ [[ sleep nproc arch getconf locale lscpu lsblk lsmod lspci lsusb vmstat iostat mpstat sar w who users last lastb lastlog printenv dig nslookup host traceroute tracepath whois findmnt blkid getent zcat gzcat bzcat xzcat zgrep zipinfo lsb_release bc expr factor cd pushd popd dirs exit return break continue shift wait jobs read getopts jq").split(" "),
);

const DENY_CMDS = new Set(
  (
    "rm rmdir mv cp mkdir mkfifo mknod touch ln truncate install shred chmod chown chgrp chattr setfacl setfattr patch useradd userdel usermod groupadd groupdel passwd chpasswd " +
    "umount swapon swapoff parted mkfs fsck losetup modprobe insmod rmmod reboot shutdown halt poweroff init telinit pkill killall skill sudo su doas pkexec " +
    "mktemp split csplit unlink rename at atrm batch scp sftp ftp ed ex vi vim nvim nano pico emacs view vimdiff gedit code visudo"
  ).split(" "),
);

const RULES: Record<string, Rule> = {};
for (const n of PURE) {
  RULES[n] = (args) => (PURE_PLAIN.has(n) ? OK : A(`${n} の判定が未定義`));
}
for (const n of DENY_CMDS) {
  RULES[n] = () => D(`「${n}」は file や状態を変える command`);
}
const NUMCMP = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
const isNum = (w: Word | undefined): boolean => !!w && !w.dyn && /^-?\d+$/.test(w.t);
/** 数の固定、または $?（引数を式として読む shell の組み込み command に渡してよい物） */
const numOrStatus = (w: Word | undefined): boolean => !!w && ((!w.dyn && /^\d+$/.test(w.t)) || w.raw.replace(/["']/g, "") === "$?");
const testRule: Rule = (args, ctx) => {
  if (ctx.name === "[" && (args.length === 0 || args[args.length - 1].t !== "]" || args[args.length - 1].quoted)) return A("[ の最後が ] でない（後ろの語が別の意味になり得る）");
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w.dyn) continue;
    if (w.t === "-t" && args[i + 1] && args[i + 1].t !== "]" && !numOrStatus(args[i + 1])) return A("-t の引数は数の固定と $? だけ通す（式として読まれる）");
    if (NUMCMP.has(w.t) && !(isNum(args[i - 1]) && isNum(args[i + 1])) && (ctx.name === "[[" || [args[i - 1], args[i + 1]].some((x) => x && (x.dyn || x.glob) && !x.quoted))) return A("数の比較は両辺が数の固定の時だけ通す（変数は算術として再評価される）");
    if (w.t === "-v" || w.t === "-R") return A("test -v / -R は添字を再評価する");
  }
  return OK;
};
const rule = (names: string, fn: Rule): void => {
  for (const n of names.split(" ")) RULES[n] = fn;
};

// 引数に左右されない純粋な物以外（上で PURE に入れたが個別規則が要る物）を個別に上書きする。
rule("test [ [[", testRule);
rule("printf", (args) => {
  if (args.some((w) => !w.dyn && /^-v/.test(w.t))) return A("printf -v は変数に代入する（添字が再評価される）");
  const k = args[0] && !args[0].dyn && args[0].t === "--" ? 1 : 0;
  const f = args[k];
  if (!f) return OK;
  if (f.dyn || f.glob) return A("printf の書式が静的に決まらない");
  const specs = f.t.replace(/%%/g, "").match(/%[^a-zA-Z%]*[a-zA-Z]?/g) ?? [];
  const risky = specs.some((x) => /\*/.test(x) || !/[sbqc]$/.test(x));
  if (risky && !args.slice(k + 1).every((w) => !w.dyn && !w.glob && /^-?\d+(\.\d+)?$/.test(w.t))) return A("printf の数の書式（%d など・*）の引数は数の固定だけ通す（zsh は式として読む）");
  return OK;
});
rule("tail", (args) => {
  const p = parseOpts(args, "nc");
  if (has(p, "-f", "-F", "--follow", "--retry")) return A("tail -f は終わらない");
  return OK;
});
rule("sort", (args) => {
  const p = parseOpts(args, "oTtkS", ["--output", "--temporary-directory", "--compress-program", "--files0-from", "--key"]);
  if (has(p, "-o", "--output")) return D("sort -o は file に書く");
  if (has(p, "--compress-program")) return A("sort --compress-program は command を実行する");
  if (p.dyn) return A("sort の引数が静的に決まらない");
  return OK;
});
rule("uniq", (args) => {
  const p = parseOpts(args, "fsw", ["--skip-fields", "--skip-chars", "--check-chars"]);
  if (p.dyn || args.some((w) => w.glob)) return A("uniq の引数が静的に決まらない（glob・展開が 2 つ目の出力先になり得る）");
  return p.pos.length > 1 ? D("uniq は 2 つ目の引数の file に書く") : OK;
});
rule("xxd", (args) => {
  const p = parseOpts(args, "cglso");
  return p.pos.length > 1 || p.dyn || args.some((w) => w.glob) ? A("xxd は 2 つ目の引数の file に書く可能性") : OK;
});
rule("tree", (args) => (has(parseOpts(args, "oLPI"), "-o") ? D("tree -o は file に書く") : OK));
rule("date", (args) => {
  const p = parseOpts(args, "dfrRsuI");
  return has(p, "-s", "--set") ? D("date -s は時計を変える") : OK;
});
rule("hostname", (args) => {
  const p = parseOpts(args, "F");
  return p.pos.length > 0 || has(p, "-F", "--file") ? D("hostname の設定は状態を変える") : OK;
});
rule("dmesg", (args) => {
  const p = parseOpts(args, "lf");
  if (has(p, "-c", "-C", "--clear", "--read-clear")) return D("dmesg -c は ring buffer を消す");
  if (has(p, "-w", "--follow", "-W", "--follow-new")) return A("dmesg -w は終わらない");
  return OK;
});
rule("ss", (args) => (has(parseOpts(args, "AFfp"), "-K", "--kill") ? D("ss -K は接続を切る") : OK));
rule("mount", (args) => (args.length === 0 ? OK : D("mount の引数ありは状態を変える")));
rule("fdisk", (args) => {
  const p = parseOpts(args, "bcHsuW");
  return has(p, "-l", "--list") && p.pos.length === 0 && !has(p, "-w") ? OK : D("fdisk は disk を変える");
});
rule("sysctl", (args) => {
  const p = parseOpts(args, "pwf");
  if (has(p, "-w", "--write", "-p", "--load") || p.pos.some((w) => w.t.includes("="))) return D("sysctl の書き込みは設定を変える");
  return OK;
});
rule("ping", (args) => {
  const p = parseOpts(args, "cWwiIsSQtTMp");
  return has(p, "-c") || has(p, "-w") ? OK : A("ping -c が無いと終わらない");
});
rule("top", (args) => (has(parseOpts(args, "ndpuUw"), "-b") ? OK : A("top は対話画面で終わらない（-b なら可）")));
rule("ifconfig", (args) => {
  const p = parseOpts(args, "");
  return p.pos.length <= 1 ? OK : D("ifconfig の設定は network を変える");
});
rule("ip", (args) => {
  const p = parseOpts(args, "nFfBt", ["-netns", "-family"]);
  const t = texts(p.pos);
  if (t.some((x) => /^(add|del|delete|change|replace|set|flush|append|prepend|annotate|save|restore|exec|flush|link|netns)$/.test(x) && x !== "link")) return D("ip の変更は network を変える");
  if (t[0] === "link" && t[1] && /^(add|del|delete|set|change|property)$/.test(t[1])) return D("ip link の変更は network を変える");
  if (t[0] === "monitor") return A("ip monitor は終わらない");
  if (p.dyn) return A("ip の引数が静的に決まらない");
  if (!/^(addr|address|a|route|r|link|l|neigh|n|rule|maddr|tunnel|netns|vrf|-?s?)$/.test(t[0] ?? "")) return A(`ip ${t[0]} は判定表に無い`);
  if (t[1] && !/^(show|list|ls|get|help|lst|sh)$/.test(t[1])) return A(`ip ${t[0]} ${t[1]} は判定表に無い`);
  return OK;
});
rule("crontab", (args) => {
  const p = parseOpts(args, "u");
  if (has(p, "-l") && !has(p, "-e", "-r", "-i") && p.pos.length === 0) return OK;
  return D("crontab の編集・置き換えは予定を変える");
});
rule("nmcli resolvectl networkctl timedatectl hostnamectl loginctl", (args, { name }) => {
  const t = texts(parseOpts(args, "pHMn").pos);
  const sub = t[0] ?? "status";
  if (/^(status|show|list|list-\w+|show-\w+|query|statistics|lldp|dns|domain|monitor)?$/.test(sub) && !/^(monitor)$/.test(sub)) return t.length <= 1 || name !== "nmcli" ? OK : A("nmcli は後ろの語で変わる");
  if (/^(set-\w+|terminate-\w+|kill-\w+|lock-\w+|unlock-\w+|enable-\w+|disable-\w+|reload|renew|reconfigure|flush-caches|revert|up|down|delete|add|modify|connect)$/.test(sub)) return D(`${name} ${sub} は状態を変える`);
  return A(`${name} ${sub} は判定表に無い`);
});

// ---------- 書く・実行する物を持つ「読む command」
rule("tee", (args) => {
  const p = parseOpts(args, "", ["--output-error"]);
  if (p.dyn) return D("tee の書き込み先が決まらない");
  return p.pos.every((w) => w.t === "/dev/null" || w.t === "/dev/stdout" || w.t === "/dev/stderr") ? OK : D("tee は file に書く");
});
rule("dd", (args) => {
  const of = args.find((w) => w.t.startsWith("of="));
  if (of && of.t !== "of=/dev/null") return D("dd of= は書き込む");
  return anyDyn(args) ? A("dd の引数が静的に決まらない") : OK;
});
rule("kill", (args) => {
  const p = parseOpts(args, "sn");
  return has(p, "-l", "-L") && p.pos.length === 0 ? OK : D("kill は process を止める");
});
rule("man", (args) => (args.length > 0 && args.every((w) => !w.dyn && !w.glob && /^[\w.+:-]+$/.test(w.t) && !w.t.startsWith("-")) ? OK : A("man の option・引数は確かめられない")));
rule("less more most pg pager info", (_a, { name }) => A(`${name} は pager で shell を起こせる（! や -P）ため中身が分からない`));
rule("security", () => A("keychain の秘密を読む可能性"));
rule("rg", (args) => {
  const p = parseOpts(args, "ABCgtTjmMdeEfrsS", ["--pre", "--pre-glob", "--hostname-bin", "--sort", "--sortr"]);
  if (has(p, "--pre", "--hostname-bin")) return A("rg --pre は command を実行する");
  if (p.dyn) return A("rg の引数が静的に決まらない");
  return OK;
});

const OUTFILE_CMDS = new Set(["uniq", "xxd", "iconv", "base64", "plutil", "sort"]);
rule("find", (args, ctx) => {
  if (anyDyn(args)) return A("find の引数が静的に決まらない");
  let v = OK;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].t;
    if (t === "-delete") return D("find -delete は消す");
    if (/^-(fprint|fprint0|fprintf|fls)$/.test(t)) return D("find -fprint 系は file に書く");
    if (/^-(exec|execdir|ok|okdir)$/.test(t)) {
      let j = i + 1;
      const inner: Word[] = [];
      while (j < args.length && !(args[j].t === ";" || args[j].t === "+")) inner.push(args[j++]);
      if (j >= args.length) return A("find -exec の終わりが見えない");
      if (inner.some((w) => /^(ba|z|da|k|a|c|tc|fi)?sh$|^busybox$|^eval$/.test(w.t.split("/").pop() ?? "") || /^\{\}$/.test(w.t) && w === inner[0])) v = worse(v, A("find -exec の先が shell（{} が shell の文字列に入り得る）"));
      if (args[j].t === "+" && OUTFILE_CMDS.has((inner[0]?.t ?? "").split("/").pop() ?? "")) v = worse(v, A("find -exec … {} + は複数の file を渡す（2 つ目が出力先になる command）"));
      const r = inner.length ? evalWords(inner, ctx.st, false) : A("find -exec の command が空");
      v = worse(v, r.d === "allow" ? OK : r);
      i = j;
    }
  }
  return v;
});

function sedScript(s: string): "ok" | "deny" | "ask" {
  let i = 0;
  const n = s.length;
  const skip = (d: string): boolean => {
    while (i < n) {
      if (s[i] === "\\") {
        i += 2;
        continue;
      }
      if (s[i] === d) {
        i++;
        return true;
      }
      i++;
    }
    return false;
  };
  while (i < n) {
    const c = s[i];
    if (/[\s;{}!,$\d~+]/.test(c)) {
      i++;
      continue;
    }
    if (c === "/") {
      i++;
      if (!skip("/")) return "ask";
      continue;
    }
    if (c === "\\") {
      const d = s[i + 1];
      if (!d) return "ask";
      i += 2;
      if (!skip(d)) return "ask";
      continue;
    }
    if (c === "s" || c === "y") {
      const d = s[i + 1];
      if (!d || /[\s\\;]/.test(d)) return "ask";
      i += 2;
      if (!skip(d) || !skip(d)) return "ask";
      while (i < n && /[gpiImMe0-9wW]/.test(s[i])) {
        if (s[i] === "w" || s[i] === "W" || s[i] === "e") return "deny";
        i++;
      }
      continue;
    }
    if ("pPdDqQnNgGhHxl=zF".includes(c)) {
      i++;
      continue;
    }
    if (c === "w" || c === "W" || c === "e") return "deny";
    if ("aic".includes(c)) {
      // 本文は行の終わりまで。行末が \ なら次の行へ続く。本文の後の行は script の続きとして読む。
      i++;
      while (i < n) {
        const nl = s.indexOf("\n", i);
        if (nl < 0) {
          i = n;
          break;
        }
        let k = nl - 1;
        let bs = 0;
        while (k >= i && s[k] === "\\") {
          bs++;
          k--;
        }
        i = nl + 1;
        if (bs % 2 === 0) break;
      }
      continue;
    }
    if (c === "r" || c === "R") return "ask";
    if ("btT:".includes(c)) {
      while (i < n && s[i] !== ";" && s[i] !== "\n") i++;
      continue;
    }
    return "ask";
  }
  return "ok";
}
rule("sed gsed", (args) => {
  const p = parseOpts(args, "efl", ["--expression", "--file", "--line-length"]);
  if (p.opts.some((o) => o.f === "-i" || o.f.startsWith("--in-place"))) return D("sed -i は file を書き換える");
  if (has(p, "-f", "--file")) return A("sed -f は script file の中身が分からない");
  if (p.dyn) return A("sed の引数が静的に決まらない");
  const scripts = p.opts.filter((o) => o.f === "-e" || o.f === "--expression").map((o) => o.v ?? "");
  if (scripts.length === 0 && p.pos[0]) scripts.push(p.pos[0].t);
  let v = OK;
  for (const sc of scripts) {
    const r = sedScript(sc);
    if (r === "deny") return D("sed の w / e / s///w は file に書く・実行する");
    if (r === "ask") v = worse(v, A("sed の script を静的に確かめられない"));
  }
  return v;
});
rule("awk gawk mawk nawk", (args) => {
  const p = parseOpts(args, "Fvfi", ["--file", "--include"]);
  if (has(p, "-f", "--file", "-i", "--include")) return A("awk -f / -i は中身が分からない");
  if (p.dyn) return A("awk の引数が静的に決まらない");
  const prog = p.pos[0]?.t ?? "";
  if (/system\s*\(|\|\s*getline|getline\s*<|\|&|print[^;}]*[>|]|printf[^;}]*[>|]|close\s*\(|fflush/.test(prog)) return D("awk の system / print > / getline は実行・書き込みをする");
  return OK;
});

rule("tar bsdtar gtar", (args) => {
  const t = texts(args);
  let modes = "";
  const first = t[0] ?? "";
  if (first && !first.startsWith("-")) modes += first;
  const DL = (DENY_LONG.tar ?? "").split(" ");
  for (const x of t) {
    if (x === "--") break;
    if (/^-[a-zA-Z0-9]+$/.test(x)) modes += x.slice(1);
    if (x.startsWith("--")) {
      const nm = x.indexOf("=") > 0 ? x.slice(0, x.indexOf("=")) : x;
      if (nm === "--list") modes += "t";
      else if (nm.length > 2 && DL.some((d) => d.startsWith(nm))) return /^--(create|extract|get|append|update|delete|catenate|concatenate|one-top-level)/.test(nm) ? D("tar の作成・展開は file を作る") : D("tar が command を実行する option（省略形を含む）");
      else if (!OPTS.tar.l.has(nm.slice(2))) return A(`tar ${nm} は許す option の表に無い`);
    }
  }
  if (/[IFr]/.test(modes.replace(/[^A-Za-z]/g, "")) && /[IF]/.test(modes)) return D("tar が command を実行する option（-I / -F）");
  if (/[xcruA]/.test(modes)) return D("tar の作成・展開は file を作る");
  if (/[^tvfzjJaOkKpPwWhHnSUXZCbLTVN]/.test(modes)) return A("tar の束ねた option が許す表に無い");
  if (modes.includes("t")) return anyDyn(args) ? A("tar の引数が静的に決まらない") : OK;
  return A("tar の動作を決められない");
});
rule("unzip", (args) => {
  const p = parseOpts(args, "dxoP");
  if (has(p, "-l", "-p", "-t", "-v", "-Z") && !has(p, "-d", "-o")) return OK;
  return D("unzip の展開は file を作る");
});
rule("gzip gunzip bzip2 xz zstd", (args) => {
  const p = parseOpts(args, "S");
  if (has(p, "-l", "-t", "--list", "--test") || (has(p, "-c", "--stdout", "-dc") && true)) return has(p, "-c", "--stdout") || has(p, "-l", "-t", "--list", "--test") ? OK : D("圧縮・展開は file を変える");
  return D("圧縮・展開は file を変える");
});

// ---------- 実行の wrapper
const dynTail = [DYNW];
rule("eval", (args, { st }) => {
  if (args.length === 0) return OK;
  if (anyDyn(args)) return A("eval の中身が静的に決まらない");
  return inner(texts(args).join(" "), st);
});
function inner(code: string, st: St): V {
  if (st.depth + 1 > MAX_DEPTH) return A("入れ子が深すぎて解析できません");
  return analyze(code, { ...st, depth: st.depth + 1 }).v;
}
rule("source .", () => A("source は file の中身が分からない"));
rule("sh bash zsh dash ksh ash", (args, { st, afterPipe, name }) => {
  let i = 0;
  let c = false;
  while (i < args.length && args[i].t.startsWith("-") && args[i].t !== "--") {
    const t = args[i].t;
    if (/^--(login|rcfile|init-file|interactive)/.test(t) || (/^-[a-zA-Z]+$/.test(t) && /[li]/.test(t))) return A(`${name} の -l / -i / --rcfile は起動 file を読む`);
    if (/^-[a-zA-Z]+$/.test(t) && t.includes("c")) c = true;
    if (t === "-o" || t === "-O" || t === "--rcfile" || t === "--init-file") i++;
    if (t === "--rcfile" || t === "--init-file") return A(`${name} の起動 file の中身が分からない`);
    if (/^--(version|help)$/.test(t) || t === "-version") return OK;
    i++;
    if (c) break;
  }
  if (args[i]?.t === "--") i++;
  if (c) {
    const sc = args[i];
    if (!sc) return A(`${name} -c の中身が無い`);
    if (sc.dyn) return A(`${name} -c の中身が静的に決まらない`);
    return inner(sc.t, st);
  }
  if (i >= args.length) return afterPipe ? D("pipe で渡された内容を shell が実行する") : A("shell が stdin の内容を実行する");
  return A(`${name} <script> は script の中身が分からない`);
});
rule("su", () => D("su は権限を変える"));
rule("command builtin", (args, ctx) => {
  const p = parseOpts(args, "", [], true);
  if (has(p, "-v", "-V")) return OK;
  return p.pos.length ? evalWords(p.pos, ctx.st, ctx.afterPipe) : OK;
});
rule("exec", (args, ctx) => {
  const p = parseOpts(args, "a", [], true);
  return p.pos.length ? evalWords(p.pos, ctx.st, ctx.afterPipe) : OK;
});
rule("nohup setsid stdbuf ionice chrt taskset", (args, ctx) => {
  const p = parseOpts(args, "oeicnp", [], true);
  if (ctx.name !== "nohup" && ctx.name !== "setsid" && p.pos.length === 0) return OK;
  return p.pos.length ? evalWords(p.pos, ctx.st, ctx.afterPipe) : OK;
});
rule("nice", (args, ctx) => {
  const p = parseOpts(args, "n", ["--adjustment"], true);
  return p.pos.length ? evalWords(p.pos, ctx.st, ctx.afterPipe) : OK;
});
rule("time", (args, ctx) => {
  const p = parseOpts(args, "fo", ["--format", "--output"], true);
  if (has(p, "-o", "--output")) return D("time -o は file に書く");
  return p.pos.length ? evalWords(p.pos, ctx.st, ctx.afterPipe) : OK;
});
rule("timeout", (args, ctx) => {
  const p = parseOpts(args, "sk", ["--signal", "--kill-after"], true);
  const rest = p.pos.slice(1);
  return rest.length ? evalWords(rest, ctx.st, ctx.afterPipe) : A("timeout の command が見えない");
});
rule("watch", (args, ctx) => {
  const p = parseOpts(args, "ndw", ["--interval", "--differences"], true);
  if (p.pos.length === 0) return A("watch の command が見えない");
  if (anyDyn(p.pos)) return A("watch の command が静的に決まらない");
  return inner(texts(p.pos).join(" "), ctx.st);
});
rule("env", (args, ctx) => {
  let i = 0;
  let v = OK;
  while (i < args.length) {
    const t = args[i].t;
    if (args[i].dyn) return A("env の引数が静的に決まらない");
    if (t === "--") {
      i++;
      break;
    }
    if (t === "-S" || t.startsWith("--split-string") || t === "-C" || t === "--chdir") return A("env -S / -C は中身が分からない");
    if (t === "-u" || t === "--unset") {
      i += 2;
      continue;
    }
    if (t.startsWith("-") && t !== "-") {
      i++;
      continue;
    }
    const am = /^([A-Za-z_]\w*)=/.exec(t);
    if (am) {
      if (DANGER_ENV.test(am[1])) return D(`環境変数 ${am[1]} の設定は command の実行を変える`);
      if (!BENIGN_ENV.has(am[1])) v = worse(v, A(`環境変数 ${am[1]} の前置きは影響が分からない`));
      i++;
      continue;
    }
    break;
  }
  const rest = args.slice(i);
  return rest.length ? worse(v, evalWords(rest, ctx.st, ctx.afterPipe)) : v;
});
rule("xargs", (args, ctx) => {
  const p = parseOpts(args, "nPILEsadJ", ["--max-args", "--max-procs", "--delimiter", "--arg-file", "--replace", "--max-lines", "--eof"], true);
  const repl = p.opts.some((o) => o.f === "-I" || o.f === "-J" || o.f === "-i" || o.f.startsWith("--replace"));
  if (p.pos.length === 0) return OK;
  if (repl) {
    const ro = p.opts.find((o) => o.f === "-I" || o.f === "-J" || o.f === "-i" || o.f.startsWith("--replace"));
    const rs = ro?.v || "{}";
    if (p.pos[0].t.includes(rs) || p.pos[0].dyn) return A("xargs の置き換えの語が先頭の command になる");
    const words = p.pos.map((w) => (w.t.includes(rs) ? { ...w, t: PH, dyn: true } : w));
    return evalWords([words[0], ...words.slice(1).map((w) => w)], ctx.st, false);
  }
  return evalWords([...p.pos, ...dynTail], ctx.st, false);
});
rule("sudo-placeholder", () => D("sudo は権限を変える"));

// ---------- ssh など
const SSH_BAD_OPT = /^(ProxyCommand|ProxyJump|LocalCommand|PermitLocalCommand|Include|KnownHostsCommand|LocalForward|RemoteForward|DynamicForward|ControlPath|ControlMaster|ControlPersist|Tunnel|SendEnv|SetEnv|ForwardAgent|ForwardX11|Match|IdentityAgent|PKCS11Provider|SecurityKeyProvider|Tag)$/i;
rule("ssh", (args, ctx) => {
  const valOpts = "bcDEeFIiJLlmOopQRSWw";
  let host: Word | null = null;
  const rest: Word[] = [];
  let v = OK;
  let i = 0;
  while (i < args.length) {
    const w = args[i];
    const t = w.t;
    if (w.dyn) {
      if (!host) return A("ssh の host が静的に決まらない");
      rest.push(...args.slice(i));
      break;
    }
    if (t === "--") {
      i++;
      if (!host && args[i]) host = args[i++];
      rest.push(...args.slice(i));
      break;
    }
    if (t.startsWith("-") && t.length > 1) {
      for (let k = 1; k < t.length; k++) {
        const ch = t[k];
        if (valOpts.includes(ch)) {
          const val = t.slice(k + 1) || args[++i]?.t;
          if (val === undefined || args[i]?.dyn) return A("ssh の option の値が静的に決まらない");
          if ("LRDFJWwSOEIm".includes(ch) && ch !== "m") {
            if (ch === "E") return D("ssh -E は log file に書く");
            return A(`ssh -${ch} は道を開く・設定や実行を変える`);
          }
          if (ch === "o") {
            const name = val.split(/[= ]/)[0];
            if (SSH_BAD_OPT.test(name)) return A(`ssh -o ${name} は実行・転送を変える`);
          }
          if (ch === "m") return A("ssh -m は MAC の指定");
          break;
        }
        if ("NfMG".includes(ch)) return A(`ssh -${ch} は command 無しの接続や背景化`);
        if (!"46CqTtvVxnkKs".includes(ch)) return A(`ssh -${ch} は許す option の表に無い`);
      }
      i++;
      continue;
    }
    if (!host) {
      host = w;
      i++;
      continue;
    }
    rest.push(...args.slice(i));
    break;
  }
  if (!host) return A("ssh の host が見えない");
  if (rest.length === 0) return A("command 無しの対話 ssh は判定できない");
  if (anyDyn(rest) || rest.some((w) => w.glob)) return A("ssh の先の command が静的に決まらない");
  const code = texts(rest).join(" ");
  if (ctx.st.depth + 1 > MAX_DEPTH) return A("入れ子が深すぎて解析できません");
  const r = analyze(code, { ...ctx.st, depth: ctx.st.depth + 1, remote: true });
  v = worse(v, r.v);
  if (r.v.d === "allow" && r.complex) v = worse(v, A("ssh の先に複雑な構文（置換・subshell・heredoc など）がある"));
  return v;
});
rule("rsync", (args) => {
  const p = parseOpts(args, "e", ["--rsh", "--rsync-path", "--exclude", "--include"]);
  if (has(p, "-e", "--rsh", "--rsync-path")) return A("rsync の -e / --rsh は command を実行する");
  if (p.dyn) return A("rsync の引数が静的に決まらない");
  const dry = has(p, "-n", "--dry-run") || has(p, "--list-only");
  return dry ? OK : D("rsync は file を作る・変える（--dry-run か --list-only なら可）");
});

// ---------- curl / wget
rule("curl", (args) => {
  const p = parseOpts(args, "AbcCdDeEFHKmoPQrtTuUwxXyYz", [
    "--output", "--request", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii", "--form", "--form-string", "--upload-file", "--config", "--header", "--user", "--cookie", "--cookie-jar", "--dump-header", "--trace", "--trace-ascii", "--stderr", "--output-dir", "--proxy", "--user-agent", "--referer", "--max-time", "--connect-timeout", "--write-out", "--url", "--json", "--etag-save", "--etag-compare", "--libcurl", "--hsts", "--alt-svc", "--retry", "--resolve", "--cacert", "--cert", "--key",
  ]);
  if (p.dyn) return A("curl の引数が静的に決まらない");
  let v = OK;
  for (const o of p.opts) {
    const f = o.f;
    if (f === "-o" || f === "--output") {
      if (o.v !== "/dev/null" && o.v !== "-") return D("curl -o は file に書く");
    } else if (f === "-O" || f === "--remote-name" || f === "-J" || f === "--remote-header-name" || f === "--remote-name-all") return D("curl -O は file に書く");
    else if (f === "-T" || f === "--upload-file") return D("curl -T は送信する");
    else if (/^(-d|-F|--json|--form|--form-string)$/.test(f) || f.startsWith("--data")) return D("curl の -d / -F は送信する");
    else if (f === "-X" || f === "--request") {
      if (!/^(GET|HEAD)$/i.test(o.v ?? "")) return D(`curl -X ${o.v ?? ""} は GET / HEAD 以外`);
    } else if (f === "-K" || f === "--config") v = worse(v, A("curl -K は設定 file の中身が分からない"));
    else if (/^(-D|--dump-header|-c|--cookie-jar|--trace|--trace-ascii|--stderr|--output-dir|--etag-save|--libcurl|--hsts|--alt-svc|--create-dirs|--remote-time)$/.test(f)) {
      if (o.v !== "-" && o.v !== "/dev/null") return D(`curl ${f} は file に書く`);
    } else if (f === "--next" || f === "-:") v = worse(v, A("curl --next は複数の要求"));
    else if (f === "-b" && o.v && o.v.includes("=") === false && isSecretPath(o.v)) v = worse(v, A("秘密の file を読む"));
  }
  if (p.opts.some((o) => o.f === "-Q" || o.f === "--quote")) return D("curl -Q は server に command を送る");
  const urls = [...p.pos.map((w) => w.t), ...p.opts.filter((o) => o.f === "--url").map((o) => o.v ?? "")];
  if (urls.some((u) => /^(gopher|gophers|dict|telnet|ldaps?|scp|sftp|ftps?|file|tftp|smb|smbs|imaps?|pop3s?|smtps?|rtsp|rtmp\w*|mqtt|ws|wss|[a-z][a-z0-9+.-]*):\/\//i.test(u) && !/^https?:\/\//i.test(u) || /^(gopher|dict|telnet|ldap|scp|sftp|ftp|file|tftp|smb|imap|pop3|smtp|rtsp|mqtt):/i.test(u))) v = worse(v, A("curl は http / https 以外の scheme を通さない"));
  if (p.pos.length === 0 && !p.opts.some((o) => o.f === "--url")) return A("curl の URL が見えない");
  return v;
});
rule("wget", (args) => {
  const p = parseOpts(args, "OoaPeiUTtwQlIAX", ["--output-document", "--output-file", "--append-output", "--directory-prefix", "--execute", "--input-file", "--post-data", "--post-file", "--body-data", "--body-file", "--method", "--save-cookies", "--user-agent", "--header", "--timeout"]);
  if (p.dyn) return A("wget の引数が静的に決まらない");
  let stdout = false;
  const spider = has(p, "--spider");
  for (const o of p.opts) {
    if (o.f === "-O" || o.f === "--output-document") {
      if (o.v === "-" || o.v === "/dev/null") stdout = true;
      else return D("wget -O は file に書く");
    } else if (/^(-o|-a|-P|--output-file|--append-output|--directory-prefix|--save-cookies|--post-data|--post-file|--body-data|--body-file)$/.test(o.f)) return D(`wget ${o.f} は file に書く・送る`);
    else if (o.f === "--method" && !/^(GET|HEAD)$/i.test(o.v ?? "")) return D("wget --method は GET / HEAD 以外");
    else if (o.f === "-e" || o.f === "--execute" || o.f === "-i" || o.f === "--input-file") return A("wget -e / -i は中身が分からない");
  }
  if (stdout || spider) return OK;
  return D("wget は file を作る（-O - か --spider なら可）");
});

// ---------- git
const GIT_READ = new Set(
  "status log show diff blame annotate ls-files ls-tree ls-remote rev-parse rev-list describe shortlog whatchanged cat-file grep show-ref show-branch for-each-ref name-rev merge-base diff-tree diff-index diff-files count-objects verify-commit verify-tag check-ignore check-attr var range-diff cherry fsck version check-mailmap get-tar-commit-id mailmap".split(" "),
);
const GIT_DENY = new Set(
  "commit push pull fetch checkout switch restore reset merge rebase add rm mv clean cherry-pick revert apply am init clone gc prune repack pack-refs update-index update-ref write-tree commit-tree mktag mktree replace filter-branch bisect send-email svn format-patch archive difftool mergetool submodule-update".split(" "),
);
// git の短い option の表（subcommand ごと）。s = 値の無い物、v = 値を取る物（別でも続けても）、o = 続けた値だけを取る物（-U5・-M90・-uno）。表に無い物は ask。
interface GitShort {
  s: string;
  v?: string;
  o?: string;
}
const GIT_SHORT: Record<string, GitShort> = {
  log: { s: "pPcmsuqiwbBzRgdtlrfF", v: "SGLneE", o: "UMC" },
  diff: { s: "pPuwbBzRaqsrNt", v: "SG", o: "UMC" },
  show: { s: "pPcmsuqiwbBzRrfF", v: "SGn", o: "UMC" },
  status: { s: "sbvz", o: "uM" },
  blame: { s: "wbefpstnlc", v: "L", o: "MC" },
  branch: { s: "avrliq" },
  tag: { s: "lvi", o: "n" },
  remote: { s: "v" },
  "stash list": { s: "pu", o: "UMC" },
  grep: { s: "aEFGHhIiLlnoPqvwxzcpWT", v: "ACem" },
  "ls-files": { s: "cdmoiskzuvtf" },
  "rev-parse": { s: "q" },
  describe: { s: "" },
  shortlog: { s: "nsecw", v: "", o: "w" },
  "cat-file": { s: "tpse" },
  "ls-remote": { s: "qt" },
  "worktree list": { s: "vz" },
  config: { s: "lz" },
};
const GIT_NOSHORT: GitShort = { s: "" };
function gitShortGate(key: string, args: Word[]): V {
  const spec = GIT_SHORT[key] ?? GIT_NOSHORT;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].t;
    if (t === "--") break;
    if (!t.startsWith("-") || t === "-" || t.startsWith("--")) continue;
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (/[0-9]/.test(ch)) continue;
      if (spec.o?.includes(ch)) break;
      if (spec.v?.includes(ch)) {
        if (k === t.length - 1) i++;
        break;
      }
      if (spec.s.includes(ch)) continue;
      return A(`git ${key} -${ch} は許す option の表に無い`);
    }
  }
  return OK;
}
const GIT_SECRET_KEY = /url|token|helper|password|passwd|credential|secret|insteadof|extraheader|askpass|proxy|signingkey|sshcommand|key/i;
/** repo の中の秘密の path を指す形（<rev>:<path>・-- <path>・pathspec） */
function gitSecretPath(args: Word[]): boolean {
  for (const w of args) {
    const t = w.t;
    if (t.startsWith("-") && t !== "--") continue;
    const cand = [t];
    const c = t.indexOf(":");
    if (c >= 0) cand.push(t.slice(c + 1).replace(/^:+/, ""));
    if (cand.some((x) => x !== "" && isSecretPath(x.replace(/^\.\//, "")))) return true;
  }
  return false;
}

rule("git", (args) => {
  let i = 0;
  while (i < args.length) {
    const w = args[i];
    const t = w.t;
    if (w.dyn) return A("git の引数が静的に決まらない");
    if (t === "-C" || t === "--git-dir" || t === "--work-tree" || t === "--namespace" || t === "--super-prefix") {
      i += 2;
      continue;
    }
    if (t === "-c" || (t.startsWith("-c") && !t.startsWith("--")) || t.startsWith("--config-env") || t === "--exec-path" || t.startsWith("--exec-path=")) return A("git -c / --exec-path は設定や実行を変える");
    if (t.startsWith("-")) {
      i++;
      continue;
    }
    break;
  }
  const sub = args[i]?.t;
  if (!sub) return OK;
  const rest = args.slice(i + 1);
  if (anyDyn(rest)) return A("git の引数が静的に決まらない");
  const p = parseOpts(rest, "");
  const t = texts(rest);
  if (GIT_DENY.has(sub)) return D(`git ${sub} は repo や file を変える`);
  if (gitSecretPath(rest)) return A("git が repo の中の秘密の file を指す");
  if (GIT_READ.has(sub)) {
    const gs = gitShortGate(sub, rest);
    if (gs.d !== "allow") return gs;
    for (const o of p.opts) {
      if (o.f === "--output") return D("git --output は file に書く");
      if (/^--(ext-diff|textconv|open-files-in-pager|upload-pack|exec|receive-pack)$/.test(o.f) || (sub === "grep" && o.f.startsWith("-O"))) return A(`git ${o.f} は外部 command を実行する`);
    }
    return OK;
  }
  switch (sub) {
    case "branch": {
      if (p.opts.some((o) => /^(-d|-D|-m|-M|-c|-C|-u|-f|-t|--delete|--move|--copy|--set-upstream-to|--unset-upstream|--edit-description|--force|--track|--no-track)$/.test(o.f))) return D("git branch の変更は branch を変える");
      {
        const gs = gitShortGate("branch", rest);
        if (gs.d !== "allow") return gs;
      }
      if (p.pos.length > 0 && !p.opts.some((o) => /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at)$/.test(o.f))) return D("git branch <name> は branch を作る");
      return OK;
    }
    case "remote": {
      {
        const gs = gitShortGate("remote", rest);
        if (gs.d !== "allow") return gs;
      }
      const s = p.pos[0]?.t;
      if (!s || s === "show" || s === "get-url") return OK;
      return D(`git remote ${s} は設定を変える`);
    }
    case "stash": {
      if (p.pos[0]?.t !== "list" && p.pos[0]?.t !== "show") return D("git stash は作業を退避・復元する");
      return gitShortGate("stash list", rest);
    }
    case "tag": {
      if (p.opts.some((o) => /^(-d|-a|-s|-u|-f|-m|-F|--delete|--annotate|--sign|--force)$/.test(o.f))) return D("git tag の変更は tag を変える");
      {
        const gs = gitShortGate("tag", rest);
        if (gs.d !== "allow") return gs;
      }
      if (p.pos.length > 0 && !p.opts.some((o) => /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at|-v|--verify)$/.test(o.f))) return D("git tag <name> は tag を作る");
      return OK;
    }
    case "config": {
      if (p.opts.some((o) => /^(--unset|--unset-all|--add|--replace-all|--edit|-e|--rename-section|--remove-section|--set|--fixed-value)$/.test(o.f))) return D("git config の書き込みは設定を変える");
      {
        const gs = gitShortGate("config", rest);
        if (gs.d !== "allow") return gs;
      }
      if (p.opts.some((o) => /^(-l|--list)$/.test(o.f))) return A("git config --list は token を含む URL が出得る");
      if (p.opts.some((o) => /^(--get-regexp|--get-urlmatch|--show-origin|--name-only|--get-color|--get-colorbool)$/.test(o.f))) return A("git config の読み方が広い");
      if (p.opts.some((o) => /^(--get|--get-all)$/.test(o.f)) || p.pos.length === 1) {
        const key = p.pos[0]?.t ?? "";
        if (p.pos.length !== 1 || GIT_SECRET_KEY.test(key)) return A("git config の key が url・token・helper に当たり得る");
        return OK;
      }
      if (p.pos.length >= 2) return D("git config <key> <value> は設定を書く");
      return A("git config の動作を決められない");
    }
    case "worktree":
      return p.pos[0]?.t === "list" ? gitShortGate("worktree list", rest) : D("git worktree の変更は worktree を変える");
    case "submodule":
      return !p.pos[0] || p.pos[0].t === "status" || p.pos[0].t === "summary" ? OK : p.pos[0].t === "foreach" ? A("git submodule foreach は command を実行する") : D("git submodule の変更は repo を変える");
    case "notes":
      return !p.pos[0] || p.pos[0].t === "list" || p.pos[0].t === "show" ? OK : D("git notes の変更は repo を変える");
    case "reflog": {
      const f = p.pos[0]?.t;
      if (f === "expire" || f === "delete") return D(`git reflog ${f} は履歴を消す`);
      if (f === "exists" || f === "show" || f === undefined) return OK;
      return /^[\w./@{}~^-]+$/.test(f) ? OK : A("git reflog の引数が確かめられない");
    }
    case "sparse-checkout":
      return p.pos[0]?.t === "list" ? OK : D("git sparse-checkout の変更は作業木を変える");
    case "lfs":
      return /^(ls-files|status|env|version|locks)$/.test(p.pos[0]?.t ?? "") ? OK : D("git lfs の変更は file を変える");
    case "bundle":
      return /^(verify|list-heads)$/.test(p.pos[0]?.t ?? "") ? OK : D("git bundle create は file を作る");
    case "help":
      return p.opts.length === 0 && p.pos.length > 0 && p.pos.every((w) => /^[\w-]+$/.test(w.t)) ? OK : A("git help の option は pager / browser を起こす");
    default:
      void t;
      return A(`git ${sub} は判定表に無い（alias の可能性）`);
  }
});

// ---------- 副 command の表（docker / kubectl / gh / helm / systemctl 等）
const DENY_VERBS =
  /^(rm|remove|rmi|prune|create|stop|kill|start|restart|up|down|exec|run|build|pull|push|tag|load|save|import|export|update|connect|disconnect|rename|pause|unpause|cp|commit|init|join|leave|deploy|install|uninstall|enable|disable|set|use|add|apply|delete|edit|patch|scale|login|logout|attach|rollback|upgrade|cordon|uncordon|drain|taint|label|annotate|replace|restore|reset|sync|merge|close|reopen|comment|review|ready|lock|unlock|transfer|fork|clone|checkout|upload|download|rerun|cancel|publish|promote|archive|unarchive|rotate|renew|revoke|trigger|dispatch|reconcile|expose|autoscale|debug|use-context|set-\w+|unset|delete-\w+|reload|reboot|poweroff|halt|mask|unmask|daemon-reload|isolate|link|clean|purge|prune|fix|pin|unpin|edit-\w+|new|kill-\w+|respawn-\w+|send-keys|source-file|run-shell|if-shell)$/;
interface SubCfg {
  val: Set<string>;
  mgmt: Set<string>;
  read: Set<string>;
  follow: Set<string>;
}
const S = (x: string): Set<string> => new Set(x.split(",").filter(Boolean));
function subRule(cfg: SubCfg, name: string): Rule {
  return (args) => {
    if (anyDyn(args)) return A(`${name} の引数が静的に決まらない`);
    const pos: string[] = [];
    let follow = false;
    for (let i = 0; i < args.length; i++) {
      const t = args[i].t;
      if (t === "--") {
        pos.push(...texts(args.slice(i + 1)));
        break;
      }
      if (t.startsWith("-")) {
        if (/^(-f|--follow|-w|--watch|-F)$/.test(t)) follow = true;
        if (cfg.val.has(t)) i++;
        continue;
      }
      pos.push(t);
    }
    const [n1, n2] = pos;
    if (!n1) return OK;
    const key = cfg.mgmt.has(n1) ? `${n1} ${n2 ?? ""}`.trim() : n1;
    if (cfg.read.has(key)) {
      if (follow && cfg.follow.has(key)) return A(`${name} ${key} の follow は終わらない`);
      return OK;
    }
    if (DENY_VERBS.test(n1) || (cfg.mgmt.has(n1) && n2 && DENY_VERBS.test(n2))) return D(`${name} ${key} は状態を変える`);
    return A(`${name} ${key} は判定表に無い`);
  };
}
RULES["docker"] = subRule(
  {
    val: S("-H,--host,-c,--context,--config,-l,--log-level,--tlscacert,--tlscert,--tlskey,--format,-f,--filter,-n,--tail,--since,--until"),
    mgmt: S("image,container,network,volume,system,context,compose,builder,buildx,node,service,stack,swarm,plugin,secret,config,manifest,trust,checkpoint"),
    read: S("ps,images,logs,inspect,info,version,top,port,diff,history,search,image ls,image inspect,image history,container ls,container ps,container inspect,container logs,container top,container diff,container port,network ls,network inspect,volume ls,volume inspect,system df,system info,context ls,context inspect,context show,compose ps,compose logs,compose config,compose ls,compose top,compose images,compose version,compose port,buildx ls,node ls,node inspect,service ls,service ps,service logs,service inspect,stack ls,stack ps,plugin ls,manifest inspect"),
    follow: S("logs,container logs,compose logs,service logs"),
  },
  "docker",
);
RULES["docker-compose"] = subRule(
  { val: S("-f,--file,-p,--project-name"), mgmt: S(""), read: S("ps,logs,config,ls,top,images,version,port"), follow: S("logs") },
  "docker-compose",
);
const rd = RULES["docker"];
RULES["docker"] = (args, c) => {
  const t = texts(args);
  if (t.includes("stats") && !t.includes("--no-stream")) return A("docker stats は --no-stream が無いと終わらない");
  if (t[0] === "stats") return OK;
  return rd(args, c);
};
RULES["kubectl"] = subRule(
  {
    val: S("-n,--namespace,--context,--kubeconfig,-s,--server,--cluster,--user,-o,--output,-l,--selector,-c,--container,--token,--as,--tail,--since"),
    mgmt: S("config,rollout,auth,top,certificate,cluster-info"),
    read: S("get,describe,logs,version,cluster-info,api-resources,api-versions,explain,events,top,top pod,top node,config view,config get-contexts,config current-context,config get-clusters,config get-users,rollout status,rollout history,auth can-i,diff,wait"),
    follow: S("logs,get"),
  },
  "kubectl",
);
RULES["helm"] = subRule(
  {
    val: S("-n,--namespace,--kube-context,--kubeconfig,-f,--values,-o,--output"),
    mgmt: S("repo,plugin,registry,dependency,show,get"),
    read: S("list,ls,status,history,search,version,template,lint,env,repo list,show all,show chart,show values,show readme,show crds,get all,get values,get manifest,get notes,get hooks,get metadata,plugin list,dependency list"),
    follow: S(""),
  },
  "helm",
);
RULES["gh"] = (args, ctx) => {
  const p = parseOpts(args, "XHfFqtR", ["--method", "--header", "--raw-field", "--field", "--input", "--jq", "--template", "--cache", "--hostname", "--repo"]);
  if (p.pos[0]?.t === "api") {
    if (anyDyn(args)) return A("gh api の引数が静的に決まらない");
    for (const o of p.opts) {
      if ((o.f === "-X" || o.f === "--method") && !/^(GET|HEAD)$/i.test(o.v ?? "")) return D("gh api -X は GET / HEAD 以外");
      if (/^(-f|-F|--field|--raw-field|--input)$/.test(o.f)) return D("gh api の -f / -F / --input は送信する");
    }
    if (p.pos[1]?.t === "graphql") return D("gh api graphql は POST");
    if (p.opts.some((o) => o.f === "-H" || o.f === "--header" || o.f === "--hostname")) return A("gh api の -H / --hostname は送り先や認証を変える");
    if (p.pos.slice(1).some((w) => /^([a-z][a-z0-9+.-]*:)?\/\//i.test(w.t) || /^[a-z][a-z0-9+.-]*:/i.test(w.t))) return A("gh api の URL の形の引数は別の host に届く");
    return OK;
  }
  return subRule(
    {
      val: S("-R,--repo,-B,--base,-H,--head,-L,--limit,-s,--state,-a,--assignee,-l,--label,-q,--jq,--json,-t,--template,-b,--branch,-w,--workflow,-u,--user,-e,--event"),
      mgmt: S("pr,issue,run,repo,release,workflow,auth,gist,secret,variable,label,cache,ruleset,extension,config,alias,codespace,project,search,ssh-key,gpg-key"),
      read: S("pr view,pr list,pr status,pr diff,pr checks,issue view,issue list,issue status,run view,run list,repo view,repo list,release view,release list,workflow view,workflow list,auth status,gist view,gist list,label list,secret list,variable list,variable get,cache list,config get,config list,extension list,search repos,search issues,search prs,search code,search commits,status,version,ruleset list,ruleset view,project list,project view,ssh-key list,gpg-key list,codespace list"),
      follow: S(""),
    },
    "gh",
  )(args, ctx);
};
RULES["systemctl"] = (args) => {
  const p = parseOpts(args, "nHMpts", ["--host", "--machine", "--property", "--type", "--state", "--lines"]);
  const sub = p.pos[0]?.t;
  if (!sub) return OK;
  if (/^(status|is-active|is-enabled|is-failed|show|list-units|list-unit-files|list-sockets|list-timers|list-dependencies|list-jobs|list-machines|cat|get-default|help|show-environment)$/.test(sub)) return OK;
  if (/^(restart|stop|start|enable|disable|daemon-reload|daemon-reexec|reload|try-restart|reload-or-restart|mask|unmask|edit|set-property|kill|reset-failed|reboot|poweroff|halt|suspend|hibernate|isolate|set-default|link|revert|preset|import-environment|set-environment|unset-environment|rescue|emergency|default|switch-root|exit)$/.test(sub)) return D(`systemctl ${sub} は service の状態を変える`);
  return A(`systemctl ${sub} は判定表に無い`);
};
rule("systemd-run", () => D("systemd-run は process を起こす"));
rule("systemd-analyze", (args) => (/^(blame|time|critical-chain|security|dump|cat-config|calendar|timespan|verify)?$/.test(args.find((w) => !w.t.startsWith("-"))?.t ?? "") ? OK : A("systemd-analyze の動作が分からない")));
rule("journalctl", (args) => {
  const p = parseOpts(args, "unpgSUtkMDFNoqmbBPcCe", ["--unit", "--lines", "--priority", "--since", "--until", "--directory", "--file", "--output", "--cursor", "--cursor-file", "--grep", "--machine", "--boot", "--namespace"]);
  if (p.opts.some((o) => /^--(vacuum-size|vacuum-time|vacuum-files|rotate|flush|sync|relinquish-var|smart-relinquish-var|setup-keys|update-catalog|cursor-file|rotate)$/.test(o.f))) return D("journalctl のこの option は journal を変える");
  if (has(p, "-f", "--follow")) return A("journalctl -f は終わらない");
  return OK;
});
rule("launchctl", (args) => {
  const s = args.find((w) => !w.t.startsWith("-"))?.t;
  if (!s) return OK;
  if (/^(list|print|print-cache|print-disabled|blame|hostinfo|procinfo|version|error|getenv|managerpid|manageruid|managername|dumpstate)$/.test(s)) return OK;
  if (/^(load|unload|bootstrap|bootout|enable|disable|kickstart|kill|start|stop|remove|submit|setenv|unsetenv|config|reboot|attach|debug|asuser|bsexec|limit|stdout|stderr)$/.test(s)) return D(`launchctl ${s} は service を変える`);
  return A(`launchctl ${s} は判定表に無い`);
});
rule("tmux", (args) => {
  const p = parseOpts(args, "LSfcT", [], true);
  if (has(p, "-f")) return A("tmux -f は設定 file の中身が分からない");
  const s = p.pos[0]?.t;
  if (!s) return A("tmux を引数無しで起こすと session を作る");
  if (/^(ls|list-sessions|list-windows|list-panes|list-clients|list-buffers|list-commands|list-keys|show-options|show|show-window-options|showw|show-environment|showenv|show-messages|has-session|has|info|display-message|display|capture-pane|capturep|show-buffer|showb)$/.test(s)) {
    if (/^(display-message|display|capture-pane|capturep)$/.test(s)) {
      const q = parseOpts(args.slice(args.findIndex((w) => w.t === s) + 1), "tFcdlTCs");
      return has(q, "-p") ? OK : A(`tmux ${s} は -p が無いと状態や buffer を変える`);
    }
    return OK;
  }
  if (s === "-V") return OK;
  if (/^(kill-\w+|new|new-\w+|send-keys|send|send-prefix|attach|attach-session|a|set-option|set|set-window-option|setw|set-environment|setenv|source-file|source|run-shell|run|if-shell|if|split-window|splitw|select-\w+|rename-\w+|respawn-\w+|detach|detach-client|bind|bind-key|unbind|unbind-key|load-buffer|loadb|save-buffer|saveb|set-buffer|setb|delete-buffer|deleteb|paste-buffer|pasteb|pipe-pane|pipep|move-\w+|swap-\w+|link-window|unlink-window|resize-\w+|copy-mode|clock-mode|confirm-before|command-prompt|wait-for|lock-\w+|break-pane|join-pane|choose-\w+|clear-history|clearhist|refresh-client|server-access|start-server|start|kill-server)$/.test(s)) return D(`tmux ${s} は session の状態を変える`);
  return A(`tmux ${s} は判定表に無い`);
});
rule("redis-cli", (args) => {
  const p = parseOpts(args, "hpanusdt", ["--user", "--pass", "--scan", "--bigkeys"], true);
  if (has(p, "--scan", "--bigkeys", "--rdb", "--pipe")) return A("redis-cli の特殊 mode は判定できない");
  const c = (p.pos[0]?.t ?? "").toLowerCase();
  const c2 = (p.pos[1]?.t ?? "").toLowerCase();
  if (!c) return A("redis-cli の対話 mode は判定できない");
  if (/^(get|mget|keys|scan|sscan|hscan|zscan|hget|hgetall|hmget|hkeys|hvals|hlen|hexists|llen|lrange|lindex|smembers|sismember|scard|zrange|zrangebyscore|zcard|zscore|zrank|ttl|pttl|type|exists|strlen|dbsize|info|ping|time|echo|lastsave|role|xrange|xlen|xinfo|randomkey|getrange|bitcount|pfcount|zcount|zrevrange|sinter|sunion|sdiff|memory|object|slowlog|client|config|command)$/.test(c)) {
    if (c === "config" && c2 !== "get") return D("redis-cli config の書き込みは設定を変える");
    if (c === "client" && !/^(list|getname|info|id)$/.test(c2)) return D("redis-cli client の変更は接続を変える");
    if (c === "memory" && !/^(usage|stats|doctor)$/.test(c2)) return A("redis-cli memory の動作が分からない");
    if (c === "slowlog" && c2 === "reset") return D("redis-cli slowlog reset は記録を消す");
    if (c === "object" && !/^(encoding|freq|idletime|refcount)$/.test(c2)) return A("redis-cli object の動作が分からない");
    return OK;
  }
  if (/^(set|del|unlink|flushall|flushdb|shutdown|debug|slaveof|replicaof|eval|evalsha|script|function|save|bgsave|bgrewriteaof|publish|incr|decr|incrby|lpush|rpush|lpop|rpop|sadd|srem|zadd|zrem|hset|hdel|expire|persist|rename|move|setex|setnx|append|mset|migrate|restore|module|acl|cluster|failover|monitor|subscribe)$/.test(c)) return D(`redis-cli ${c} は DB を変える・実行する`);
  return A(`redis-cli ${c} は判定表に無い`);
});

// ---------- DB
const SQL_WRITE =
  /\b(insert|update|delete|drop|create|alter|truncate|replace|attach|detach|vacuum|reindex|grant|revoke|copy|call|exec|execute|merge|lock|analyze|comment|set|reset|begin|commit|rollback|savepoint|load_extension|writefile|readfile|pg_read_file|lo_import|lo_export|outfile|dumpfile|do|prepare|refresh|cluster|listen|notify)\b|\\(!|o|copy|i|ir|w|g|gexec|e|lo_\w+|set|\|)|(^|\s|;)\.(write|read|shell|system|import|output|once|save|backup|restore|load|open|excel|clone|cd|log|recover)\b/i;
const SQL_READ = /^\s*(select|explain|with|show|describe|desc|table|values|pragma\s+(table_info|table_list|index_list|foreign_key_list|database_list)|\\(d|l|dt|conninfo|z|du|dn)\b|\.(tables|schema|databases|indexes|headers|mode|dump|fullschema|help|dbinfo))/i;
function sqlJudge(sql: string, name: string): V {
  if (SQL_WRITE.test(sql)) return D(`${name} の SQL は DB を書き換える・外へ出す可能性`);
  if (SQL_READ.test(sql)) return OK;
  return A(`${name} の SQL が読むだけと確かめられない`);
}
rule("sqlite3", (args) => {
  const p = parseOpts(args, "", ["-cmd", "-init", "-separator", "-newline", "-nullvalue", "-vfs", "-A"]);
  if (p.dyn) return A("sqlite3 の引数が静的に決まらない");
  if (has(p, "-init")) return A("sqlite3 -init は中身が分からない");
  const sqls = [...p.opts.filter((o) => o.f === "-cmd").map((o) => o.v ?? ""), ...p.pos.slice(1).map((w) => w.t)];
  if (sqls.length === 0) return A("sqlite3 の対話 mode は判定できない");
  return sqls.map((q) => sqlJudge(q, "sqlite3")).reduce(worse, OK);
});
rule("psql mysql mariadb", (args, { name }) => {
  const p = parseOpts(args, "hpUdcfeP", ["--command", "--file", "--execute", "--host", "--user", "--dbname"]);
  if (p.dyn) return A(`${name} の引数が静的に決まらない`);
  if (has(p, "-f", "--file")) return A(`${name} -f は file の中身が分からない`);
  const q = p.opts.filter((o) => ["-c", "--command", "-e", "--execute"].includes(o.f)).map((o) => o.v ?? "");
  if (q.length === 0) return A(`${name} の対話 mode は判定できない`);
  return q.map((s) => sqlJudge(s, name)).reduce(worse, OK);
});
rule("mysqladmin", (args) => {
  const t = texts(parseOpts(args, "hpuPS").pos);
  return t.length && t.every((x) => /^(status|ping|processlist|variables|version|extended-status)$/.test(x)) ? OK : A("mysqladmin の動作が分からない");
});

// ---------- 言語 runtime
const CODE_BAD: Record<string, RegExp> = {
  python: /\bos\.(system|popen|remove|unlink|rmdir|rename|mkdir|makedirs|exec\w*|spawn\w*|kill)|subprocess|shutil|\bopen\s*\([^)]*['"][wax+]|\.write(_text|_bytes)?\s*\(|__import__|\beval\s*\(|\bexec\s*\(|socket|urllib|requests|tempfile/,
  node: /child_process|\bexec(Sync)?\b|spawn|\bfs\b|writeFile|appendFile|unlink|rmSync|mkdirSync|process\.kill|Bun\.write|require\(|import\(|eval\(/,
  perl: /\bsystem\b|\bexec\b|`|\bunlink\b|\brmdir\b|\brename\b|\bmkdir\b|\bopen\b|\bkill\b|\bqx\b|File::|syswrite|\bprint\s*\w*\s*>/,
  ruby: /\bsystem\b|\bexec\b|`|%x|File\.|FileUtils|IO\.popen|Kernel|\bopen\b|spawn|rm_rf|unlink|Dir\./,
};
function runtime(kind: string, evalFlags: string[], verFlags: string[]): Rule {
  return (args) => {
    if (anyDyn(args)) return A(`${kind} の引数が静的に決まらない`);
    const t = texts(args);
    if (t.length === 1 && verFlags.includes(t[0])) return OK;
    const i = t.findIndex((x) => evalFlags.includes(x));
    if (i >= 0) {
      const code = t.slice(i + 1).join(" ");
      void code;
      return A(`${kind} の code は中身が任意`);
    }
    if (kind === "python" && t[0] === "-m" && t[1] === "json.tool" && t.length <= 3) return OK;
    return A(`${kind} の実行は任意の code`);
  };
}
rule("python python3 python2 pypy pypy3", runtime("python", ["-c"], ["--version", "-V"]));
rule("node nodejs bun deno", (args, c) => {
  if (c.name === "bun" || c.name === "deno") return pkgRule(c.name)(args, c);
  return runtime("node", ["-e", "-p", "--eval", "--print"], ["--version", "-v"])(args, c);
});
rule("perl", runtime("perl", ["-e", "-E"], ["--version", "-v"]));
rule("ruby", runtime("ruby", ["-e"], ["--version", "-v"]));

// ---------- package manager / build
interface Pkg {
  read: string;
  deny: string;
}
const PKG: Record<string, Pkg> = {
  npm: { read: "ls,list,ll,la,view,info,show,v,outdated,audit,root,prefix,bin,ping,whoami,search,explain,why,fund,help,--version,-v,doctor,query,pkg", deny: "install,i,add,ci,uninstall,remove,rm,r,un,update,up,upgrade,publish,pack,link,ln,init,create,exec,x,rebuild,rb,dedupe,ddp,prune,version,cache,login,logout,adduser,token,deprecate,unpublish,dist-tag,owner,team,access,star,unstar,set-script,test,t,tst,build,start,stop,restart,diff,completion,edit,repo,docs,bugs,home,set,get" },
  pnpm: { read: "ls,list,why,outdated,audit,view,info,--version,-v,root,bin,help", deny: "add,install,i,remove,rm,uninstall,un,update,up,upgrade,publish,pack,link,unlink,init,create,exec,dlx,rebuild,dedupe,prune,store,test,t,build,start,import,patch,fetch,deploy,env,setup" },
  yarn: { read: "list,info,why,outdated,audit,--version,-v,help,licenses,workspaces", deny: "add,install,remove,upgrade,up,publish,pack,link,unlink,init,create,exec,dlx,rebuild,dedupe,cache,test,build,start,version,import,patch,set,plugin,global,autoclean" },
  bun: { read: "--version,-v,--revision,help", deny: "install,i,add,a,remove,rm,update,upgrade,test,build,init,create,link,unlink,publish,patch,x,exec,outdated" },
  deno: { read: "--version,-V,info,doc,lint", deny: "install,uninstall,add,remove,upgrade,test,bench,compile,init,fmt,task,publish,bundle" },
  pip: { read: "list,show,freeze,check,--version,-V,help,inspect,debug,index,hash", deny: "install,uninstall,download,wheel,lock,cache" },
  cargo: { read: "tree,metadata,search,version,--version,-V,pkgid,locate-project,verify-project,help", deny: "build,test,run,check,clippy,fmt,install,uninstall,add,remove,update,clean,publish,fetch,bench,doc,new,init,package,vendor,fix,rustc,rustdoc,login,yank,owner" },
  go: { read: "version,env,list,doc,help,vet-placeholder", deny: "build,test,run,get,install,mod,generate,clean,vet,fmt,work,tool,fix,bug" },
  gem: { read: "list,ls,env,--version,-v,help,which,contents,spec,search,query,dependency,info,outdated", deny: "install,uninstall,update,build,push,yank,cleanup,fetch,pristine,sources,signin,signout,owner,unpack" },
  brew: { read: "list,ls,info,search,--version,-v,--prefix,--cellar,--cache,--repository,config,outdated,deps,uses,leaves,desc,cat,tap,help,--caskroom,home-placeholder", deny: "install,uninstall,remove,rm,upgrade,update,tap-new,untap,cleanup,link,unlink,pin,unpin,services,fetch,reinstall,autoremove,bundle,create,edit,doctor,migrate,trace,reset,postinstall,developer,analytics,commands" },
  apt: { read: "list,show,search,policy,depends,rdepends,showpkg,--version,-v,help,showsrc", deny: "install,remove,purge,update,upgrade,full-upgrade,dist-upgrade,autoremove,autoclean,clean,edit-sources,satisfy,download,reinstall,source,build-dep,mark,hold,unhold" },
  "apt-get": { read: "--version,-v,help,check", deny: "install,remove,purge,update,upgrade,full-upgrade,dist-upgrade,autoremove,autoclean,clean,source,build-dep,download,reinstall,changelog" },
  "apt-cache": { read: "search,show,policy,depends,rdepends,showpkg,madison,stats,pkgnames,dump,showsrc,unmet,--version,-v", deny: "gencaches" },
  dpkg: { read: "-l,--list,-L,--listfiles,-s,--status,-S,--search,-p,--print-avail,--version,-C,--audit,--get-selections,--print-architecture", deny: "-i,--install,-r,--remove,-P,--purge,--configure,--unpack,--set-selections,--add-architecture,--remove-architecture" },
  "dpkg-query": { read: "-l,--list,-L,-s,--status,-S,-W,--show,-p,--print-avail,--version", deny: "" },
  dnf: { read: "list,info,search,repolist,provides,deplist,history,check-update,--version,help,repoquery,whatprovides", deny: "install,remove,erase,update,upgrade,downgrade,reinstall,autoremove,clean,makecache,swap,distro-sync,mark,module,group" },
  yum: { read: "list,info,search,repolist,provides,deplist,history,check-update,--version,help,whatprovides", deny: "install,remove,erase,update,upgrade,downgrade,reinstall,autoremove,clean,makecache,swap,distro-sync,group" },
  apk: { read: "info,list,search,policy,--version,-V,version,stats", deny: "add,del,update,upgrade,fix,cache,add-placeholder" },
};
function pkgRule(name: string): Rule {
  const cfg = PKG[name];
  const read = S(cfg.read);
  const deny = S(cfg.deny);
  return (args) => {
    if (anyDyn(args)) return A(`${name} の引数が静的に決まらない`);
    const t = texts(args);
    const s = t.find((x, i) => !x.startsWith("-") || i === 0 || ["--version", "-v", "-V"].includes(x)) ?? "";
    const sub = t[0]?.startsWith("-") ? t[0] : s;
    const rest = t.slice(t.indexOf(sub) + 1);
    if (!sub) return OK;
    if (/^(npm|pnpm|yarn|bun)$/.test(name) && (sub === "run" || sub === "run-script")) {
      const sc = rest.find((x) => !x.startsWith("-")) ?? "";
      return /^(test|tests|build|lint|compile|dev|start)$/.test(sc) ? D(`${name} run ${sc} は test / build で file を作る`) : A(`${name} run ${sc} は script の中身が分からない`);
    }
    if (name === "npm" && sub === "audit" && rest.includes("fix")) return D("npm audit fix は package を変える");
    if (name === "npm" && (sub === "config" || sub === "c")) return /^(get|list|ls)$/.test(rest[0] ?? "") ? OK : D("npm config の変更は設定を変える");
    if (name === "npm" && sub === "pkg") return rest[0] === "get" ? OK : D("npm pkg の変更は package.json を変える");
    if ((name === "npm" || name === "pnpm" || name === "yarn") && sub === "config") return /^(get|list|ls)$/.test(rest[0] ?? "") ? OK : D(`${name} config の変更は設定を変える`);
    if (name === "bun" && sub === "pm") return rest[0] === "ls" ? OK : A("bun pm の動作が分からない");
    if (name === "bun" && sub === "run") return A("bun run は script の中身が分からない");
    if (name === "go" && sub === "env") return rest.includes("-w") || rest.includes("-u") ? D("go env -w は設定を変える") : OK;
    if (name === "brew" && sub === "tap") return rest.length === 0 ? OK : D("brew tap <repo> は tap を足す");
    if (name === "brew" && sub === "services") return rest[0] === "list" ? OK : D("brew services は service を変える");
    if (name === "pip" && sub === "config") return /^(list|get|debug)$/.test(rest[0] ?? "") ? OK : D("pip config の変更は設定を変える");
    if (name === "pip" && sub === "cache") return /^(list|dir|info)$/.test(rest[0] ?? "") ? OK : D("pip cache の変更は cache を消す");
    if (read.has(sub)) return OK;
    if (deny.has(sub)) return D(`${name} ${sub} は file や環境を変える`);
    if (name === "dpkg" || name === "dpkg-query") return A(`${name} ${sub} は判定表に無い`);
    return A(`${name} ${sub} は判定表に無い`);
  };
}
for (const n of Object.keys(PKG)) if (n !== "bun" && n !== "deno") RULES[n] = pkgRule(n);
RULES["pip3"] = pkgRule("pip");
RULES["dpkg-query"] = () => OK;
RULES["npx"] = () => A("npx は package を取って実行する");
RULES["bunx"] = () => A("bunx は package を取って実行する");
RULES["uv"] = () => A("uv の動作が分からない");
rule("pacman", (args) => {
  const t = args.find((w) => w.t.startsWith("-"))?.t ?? "";
  if (/^-(Q|Ss|Si|Sl|F)/.test(t) || /^--(query|search)$/.test(t)) return OK;
  if (/^-[SRUD]/.test(t)) return D("pacman の変更は package を変える");
  return A("pacman の動作が分からない");
});
rule("rpm", (args) => {
  const t = args.find((w) => w.t.startsWith("-"))?.t ?? "";
  if (/^-(q|V)/.test(t) || /^--(query|verify|version)$/.test(t)) return OK;
  if (/^-[iUeF]/.test(t) || /^--(install|upgrade|erase|freshen)$/.test(t)) return D("rpm の変更は package を変える");
  return A("rpm の動作が分からない");
});
rule("make cmake ninja gcc g++ cc clang clang++ rustc javac mvn gradle pytest jest vitest mocha tox nox c++ ld as ar", (_a, { name }) => D(`${name} は build / test で file を作る`));
rule("tsc", (args) => {
  const t = texts(args);
  if (t.includes("--version") || t.includes("-v") || t.includes("--help") || t.includes("-h")) return OK;
  if (t.includes("--noEmit")) return A("tsc --noEmit は file は作らないが project の設定を実行する");
  return D("tsc は build で file を作る");
});
rule("export readonly", (args) => {
  for (const w of args) {
    const nm = w.raw.split("=")[0];
    if (/[$`*?[{~]/.test(nm) || (!w.raw.includes("=") && (w.dyn || w.glob))) return A("export の引数の glob・展開は名前が決まらない");
    const m = /^([A-Za-z_]\w*)=/.exec(w.t);
    if (m && DANGER_ENV.test(m[1])) return D(`環境変数 ${m[1]} の設定は command の実行を変える`);
    if (/^-/.test(w.t) || assignRisky(w)) return A("export の option・添字・再評価される値は確かめられない");
  }
  return OK;
});
rule("declare typeset local let unset read mapfile readarray", (_a, { name }) => A(`${name} は変数を再評価する（添字の $( ）ため通さない`));
rule("alias unalias trap set shopt hash enable builtin-placeholder coproc", (_a, { name }) => A(`${name} は shell の動作を変える`));
rule("umask ulimit", () => OK);


// ---------- 許す option の表（表に無い option は ask。書く・送る・実行すると分かっている物の省略形は deny）
interface OptSpec {
  s: string; // 値を取らない短い option
  v: string; // 値を取る短い option
  l: Set<string>; // 長い option（= の前の完全一致）
}
const OS = (s: string, v: string, l: string): OptSpec => ({ s, v, l: new Set(l.split(/[\s,]+/).filter(Boolean)) });
const LN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
// 長い option のうち、書く・送る・実行する物（省略形も deny にする）
const DENY_LONG: Record<string, string> = {
  sort: "--output --compress-program",
  sed: "--in-place",
  curl: "--output --remote-name --remote-name-all --remote-header-name --request --data --data-raw --data-binary --data-urlencode --data-ascii --form --form-string --upload-file --json --dump-header --cookie-jar --trace --trace-ascii --stderr --output-dir --etag-save --libcurl --hsts --alt-svc --create-dirs --config --quote --upload-flags --variable --proxy-header",
  wget: "--output-document --output-file --append-output --directory-prefix --save-cookies --post-data --post-file --body-data --body-file --method --execute --input-file --rejected-log --save-headers --mirror --recursive --backups --timestamping --warc-file --use-server-timestamps",
  journalctl: "--vacuum-size --vacuum-time --vacuum-files --rotate --flush --sync --relinquish-var --smart-relinquish-var --setup-keys --update-catalog --cursor-file --interval",
  git: "--output --ext-diff --textconv --open-files-in-pager --upload-pack --exec --receive-pack --output-indicator-new",
  tar: "--to-command --checkpoint-action --use-compress-program --rsh-command --rmt-command --info-script --new-volume-script --one-top-level --extract --get --create --append --update --delete --catenate --concatenate",
  rsync: "--write-batch --only-write-batch --log-file --remove-source-files --delete --delete-before --delete-after --delete-during --delete-delay --delete-excluded --delete-missing-args --daemon --config --out-format --rsh --rsync-path --remove-sent-files --files-from --temp-dir --partial-dir --backup --backup-dir --compare-dest --copy-dest --link-dest --write-devices",
};
const DENY_TREE_FALLBACK = "";
void DENY_TREE_FALLBACK;
const OPTS: Record<string, OptSpec> = {};
const defOpt = (names: string, s: string, v: string, l: string): void => {
  for (const n of names.split(" ")) OPTS[n] = OS(s, v, l);
};
const HV = "help version";
defOpt("ls", "aAbBcCdfFgGhHiklLmnNopqQrRsStuUvxXZ1", "IwT", `${HV} all almost-all human-readable classify color directory dereference inode reverse recursive size time time-style sort group-directories-first full-time numeric-uid-gid hide ignore no-group literal quote-name author si file-type indicator-style width tabsize format escape context zero`);
defOpt("cat", "AbeEnstTuv", "", `${HV} show-all number-nonblank show-ends number squeeze-blank show-tabs show-nonprinting`);
defOpt("head", `qvz${LN.slice(52)}`, "nc", `${HV} bytes lines quiet silent verbose zero-terminated`);
defOpt("tail", `qvz${LN.slice(52)}`, "nc", `${HV} bytes lines quiet silent verbose zero-terminated`);
defOpt("wc", "clmwL", "", `${HV} bytes chars lines words max-line-length`);
defOpt("grep egrep fgrep zgrep", "aEFGHhIiLlnoPqRrsTUuVvwxyzZbc", "ABCdDefmX", `${HV} extended-regexp fixed-strings basic-regexp perl-regexp ignore-case no-ignore-case invert-match word-regexp line-regexp count color colour files-without-match files-with-matches max-count byte-offset with-filename no-filename only-matching quiet silent no-messages recursive dereference-recursive include exclude exclude-dir exclude-from line-number initial-tab null null-data text binary-files directories devices after-context before-context context regexp file label line-buffered binary`);
defOpt("rg", "aEFhHiIlLnNopqsSuUvwxzP.", "ABCgtTjmMdefrE", `${HV} after-context before-context context glob type type-not threads max-count max-depth max-columns regexp file replace encoding ignore-case case-sensitive smart-case fixed-strings word-regexp line-regexp invert-match files-with-matches files-without-matches count count-matches line-number no-line-number only-matching quiet hidden no-ignore unrestricted follow files json heading no-heading color column vimgrep stats no-messages sort sortr type-list pretty with-filename no-filename multiline null text trim glob-case-insensitive iglob line-buffered no-config no-ignore-vcs max-filesize`);
defOpt("ps", "aAcCdeEfFghHjlLmMnNOpqrsStTuUvVwxXyZ-", "oOpqstuUCGgPxX", `${HV} forest headers no-headers sort format cols columns width lines rows user pid ppid`);
defOpt("df", "aBhHiklmPTvx", "tBxt", `${HV} all human-readable si inodes local portability print-type total type exclude-type output block-size no-sync sync`);
defOpt("du", "abchHklmPsSxDL0", "dtBX", `${HV} all apparent-size bytes total dereference-args human-readable si summarize separate-dirs one-file-system max-depth threshold exclude time block-size count-links`);
defOpt("free", "bhklmstvwcCLV", "sc", `${HV} bytes kilo mega giga tera peta human si lohi total seconds count wide committed line`);
defOpt("pwd whoami uname uptime hostid logname groups id arch nproc true false : sleep", "LPaimnoprsvIUp", "", `${HV} logical physical all machine nodename kernel-name kernel-release kernel-version operating-system processor hardware-platform since pretty user group name real context zero ignore`);
// echo・printf は option の表を持たない（`echo "---branch"` のような区切りの語も文字として通す。printf -v だけは個別の規則で ask）
defOpt("stat", "LfcLtZ", "c", `${HV} dereference file-system format printf terse`);
defOpt("file", "bciIhLlNnsrzZk0", "fmP", `${HV} brief mime mime-type mime-encoding dereference no-dereference keep-going`);
defOpt("readlink realpath basename dirname", "fenmqszaP", "", `${HV} canonicalize canonicalize-existing canonicalize-missing no-newline relative-to relative-base no-symlinks quiet strip zero multiple suffix`);
defOpt("which type whereis whois dig nslookup host traceroute tracepath", "a46bfmqsuvx", "tcpqWCRwlMNSi", `${HV}`);
defOpt("cut tr tac rev nl column fold expand unexpand paste join comm diff cmp od hexdump strings seq base64 xxd md5 shasum md5sum sha1sum sha256sum sha512sum sha224sum sha384sum cksum b2sum", "abcdefghiklmnoqrstuvwxyzABCDEFGHILNPRSTUVWXZ0123456789", "bdfjlnstwEAZ", `${HV} bytes characters fields delimiter complement only-delimited output-delimiter zero-terminated side-by-side unified context brief recursive ignore-case ignore-all-space ignore-space-change ignore-blank-lines show-c-function new-file no-dereference color width tabs separator padding table table-column-names output-separator decode wrap ignore-garbage check status warn quiet tag text binary strict zero check-order nocheck-order total format equal-width number-nonblank number-format number-separator starting-line-number body-numbering header-numbering footer-numbering join-blank-lines no-renumber bytes-read ignore-initial print-bytes skip-bytes verbose read-bytes endian address-radix output-duplicates traditional`);
defOpt("pgrep pidof pstree", "acdfiLlnoOrstuUvVxFGghHPpAaUZ", "tuUPGgsFNnT", `${HV} count delimiter full ignore-case list-name list-full newest oldest parent runstate session terminal uid euid pgroup group nslist ns pidfile inverse exact lightweight signal`);
defOpt("lsof", "abcCdDfFgGhHiKlLnNoOpPRsStTuUvVwWxXzZ", "cdDgiopsSuUKrTfFeE", `${HV}`);
defOpt("netstat", "aAcCdeFgGhilLnNoprsStuvVwxXZ46", "", `${HV} all numeric programs listening statistics route interfaces extend verbose wide symbolic tcp udp raw unix timers continuous groups masquerade`);
defOpt("ss", "46aAbDefhHilmnoprstuwxZ", "AFfpMNQ", `${HV} all numeric listening processes summary tcp udp raw unix extended info memory options timestamp resolve family no-header oneline`);
defOpt("w who users last lastb lastlog printenv", "bdfhHilmpqrsTuUwxaFi0", "nftTuUcCpSNtu", `${HV} count heading short idle ip-addr login lookup process users boot dead runlevel time-format since until fulltimes hostlast limit present system file`);
defOpt("lscpu lsblk lsmod lspci lsusb vmstat iostat mpstat sar findmnt blkid getent locale getconf", "abBcCdDeEfFgGhHIiJklLmMnNoOpPqrsStTuUvVwWxXyzZ1", "oOtdsTSPpnNuUfFDBIbhcCwx", `${HV} all bytes json list noheadings output output-all paths pairs raw tree topology fs real nodeps sort submounts target source types options evaluate poll verbose kernel fstab mtab`);
defOpt("zcat gzcat bzcat xzcat zipinfo jq expr factor test [ [[ bc cd pushd popd dirs exit return break continue shift wait jobs getopts ldconfig lsb_release", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "", `${HV} compact-output raw-output slurp null-input exit-status tab indent arg argjson slurpfile rawfile args jsonargs seq stream ascii-output sort-keys color-output monochrome-output join-output raw-output0 unbuffered from-file raw-input`);
defOpt("sort", "bcCdfghiMmnRrsuVz", "kStTo", `${HV} ignore-leading-blanks check check-silent dictionary-order ignore-case general-numeric-sort human-numeric-sort ignore-nonprinting month-sort merge numeric-sort random-sort reverse sort stable key field-separator unique version-sort zero-terminated parallel batch-size buffer-size debug`);
defOpt("uniq", "cdDiuz", "fsw", `${HV} count repeated all-repeated ignore-case unique zero-terminated skip-fields skip-chars check-chars group`);
defOpt("date", "RsuIr", "dfr", `${HV} date file iso-8601 rfc-email rfc-3339 reference utc universal debug resolution`);
defOpt("dmesg", "Txk", "lf", "ctime human decode kernel level facility");
defOpt("sed gsed", "nEersuz", "elf", `${HV} quiet silent expression regexp-extended separate null-data unbuffered line-length posix debug sandbox binary`);
defOpt("rsync", "nvaruhtlpgoDHAXzPcxiqSWdLK", "e", `${HV} dry-run verbose archive recursive update human-readable times links perms group owner devices specials hard-links acls xattrs compress progress checksum one-file-system itemize-changes quiet sparse whole-file dirs copy-links list-only stats exclude include exclude-from include-from filter size-only ignore-times no-motd bwlimit timeout contimeout port numeric-ids info debug`);
defOpt("curl", "sSIiLvfkg46GNOJ", "mAHeubwYyXoDrKcCtTdFxQ", `${HV} silent show-error head include location verbose fail insecure get compressed no-progress-meter http1.1 http2 http3 ipv4 ipv6 max-time connect-timeout header user-agent url retry retry-delay retry-max-time write-out referer cookie user max-redirs request output dump-header range resolve cacert capath cert key proxy no-buffer fail-with-body location-trusted no-keepalive http1.0 tlsv1.2 tlsv1.3 interface dns-servers show-headers`);
defOpt("wget", "qvVdnNSTtwcL46", "OoTtwUuQ", `${HV} quiet verbose no-verbose spider server-response timeout tries wait user-agent header output-document no-check-certificate no-cache continue max-redirect no-proxy method content-on-error`);
defOpt("journalctl", "abekmoqrxlNFfunpgSUtDBCM", "unpgSUtkMDFNoCcm", `${HV} unit user-unit lines priority since until grep boot output no-pager reverse utc system user dmesg kernel catalog quiet all full no-full case-sensitive output-fields list-boots disk-usage field identifier facility no-tail merge directory file machine namespace follow show-cursor after-cursor cursor lines=`);
defOpt("git", LN, "", `${HV} oneline stat shortstat numstat name-only name-status graph decorate no-decorate all abbrev-commit pretty format date since until after before author committer grep max-count skip reverse follow merges no-merges first-parent patch no-patch color no-color cached staged summary relative diff-filter word-diff color-words check stat-width pickaxe-regex full-history branches tags remotes invert-cherry invert-grep ancestry-path left-right cherry-pick cherry-mark boundary topo-order date-order author-date-order abbrev short long verify show-toplevel git-dir abbrev-ref symbolic-full-name is-inside-work-tree show-prefix show-cdup absolute-git-dir exact-match contains always dirty porcelain branch ignored untracked-files show-stash no-pager paginate no-optional-locks no-replace-objects literal-pathspecs list merged no-merged points-at no-contains sort count verbose quiet name remote heads refs get get-all get-regexp show-origin name-only get-url oneline-abbrev-commit others cached deleted modified ignored exclude-standard full-name stage unmerged killed directory eol recurse-submodules textconv-none minimal patience histogram diff-algorithm ignore-space-change ignore-all-space ignore-blank-lines ignore-space-at-eol no-renames find-renames find-copies indent-heuristic compact-summary dirstat raw numstat src-prefix dst-prefix no-prefix function-context unified inter-hunk-context line-prefix not exclude since-as-filter tags-only null mailmap no-mailmap use-mailmap expand-tabs notes no-notes log-size children parents regexp-ignore-case basic-regexp extended-regexp fixed-strings all-match perl-regexp max-depth and or count show-function heading break column no-index untracked files-with-matches files-without-matches line-number only-matching threads full-tree object-only name-status show-signature encoding input-encoding root no-abbrev format-patch-none lines-ignored first-parent-only`);
defOpt("gh", "RLslqwbuteaAHSpvwB", "RLslqwbuteaAHSB", `${HV} repo limit state json jq template label author assignee base head branch workflow user event comments patch name-only color status search paginate hostname log log-failed job verbose exit-status attempt include silent slurp cache method mention app draft no-color web-none all fields interval milestone commit created reviewed-by review-requested visibility language topic owner sort order archived source fork`);
defOpt("docker docker-compose", "aqfnlsdtHcv", "fnlsHctv", `${HV} format filter tail since until no-trunc all quiet size latest last no-stream timestamps details follow digests human no-trunc project-name file services status running filter-name`);
defOpt("kubectl", "noAlcfpwLRs", "noAlcfpL", `${HV} namespace output selector container all-namespaces show-labels no-headers tail since previous timestamps field-selector sort-by context all-containers watch limit chunk-size show-kind label-columns raw filename recursive for timeout limit-bytes since-time ignore-errors template server-print selector`);
defOpt("helm", "nofaAqd", "nof", `${HV} namespace output all-namespaces all short date max filter deployed failed pending superseded uninstalled uninstalling reverse revision`);
defOpt("systemctl", "tlaqnpHMoStTs", "tnpoHMsS", `${HV} type all full no-pager no-legend no-ask-password failed user system state property lines output plain value quiet show-types recursive reverse after before with-dependencies since until job-mode`);
defOpt("systemd-analyze", "", "", `${HV} no-pager user system order require from-pattern to-pattern fuzz`);
defOpt("tree", "adfilpsugDFqNQCnxLP", "LPIo", `${HV} dirsfirst noreport charset du si prune filelimit timefmt fromfile gitignore`);
defOpt("tar", "tvfzjJaOkKpPwWhHnSUxXZ", "fCbLTVNIFM", "list verbose file gzip bzip2 xz zstd wildcards exclude directory numeric-owner no-recursion absolute-names totals help version index-file ignore-case anchored");
defOpt("ip", "46dhjnorstV", "Ff", "brief details json pretty statistics resolve family oneline numeric color help version");
defOpt("ifconfig ping top crontab hostname mount fdisk sysctl nmcli resolvectl networkctl timedatectl hostnamectl loginctl", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "cWwiIsSQtTMpnduUPf", `${HV} brief details json pretty statistics resolve family oneline numeric no-pager no-legend all property value lines output host machine list`);
defOpt("unzip zip gzip gunzip bzip2 xz zstd", "lptvZ1mCaqcdt", "", "list test verbose stdout decompress quiet");
defOpt("python python3 node ruby perl", "cVvmeEp", "", `${HV} version`);

function optGate(name: string, args: Word[]): V {
  const spec = OPTS[name];
  if (!spec) return OK;
  const dl = (DENY_LONG[name] ?? "").split(" ").filter(Boolean);
  const num = spec.s.includes("1") || /[0-9]/.test(spec.s);
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w.dyn) continue;
    const t = w.t;
    if (t === "--") break;
    if (!t.startsWith("-") || t === "-") continue;
    if (t.startsWith("--")) {
      const nm = t.indexOf("=") > 0 ? t.slice(0, t.indexOf("=")) : t;
      const bare = nm.slice(2);
      if (spec.l.has(bare) && !(bare === "" )) continue;
      if (dl.some((d) => d === nm || (nm.length > 2 && d.startsWith(nm)))) return D(`${name} ${nm} は書く・送る・実行する option（省略形を含む）`);
      return A(`${name} ${nm} は許す option の表に無い`);
    }
    // 短い option（束ねも 1 文字ずつ）
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (spec.v.includes(ch)) {
        if (k === t.length - 1) i++;
        break;
      }
      if (spec.s.includes(ch)) continue;
      if (num && /[0-9]/.test(ch)) continue;
      return A(`${name} -${ch} は許す option の表に無い`);
    }
  }
  return OK;
}

// ---------------------------------------------------------------- D9b: 秘密・外への到達・ssh・git・任意の code

const PATH_CONTENT = new Set(
  "cat head tail grep egrep fgrep zgrep rg strings wc od hexdump xxd cut paste join comm diff cmp md5 shasum md5sum sha1sum sha256sum sha512sum sha224sum sha384sum cksum b2sum base64 nl tac rev column fold expand unexpand sort uniq sed gsed awk gawk mawk nawk jq zcat gzcat bzcat xzcat zstdcat zipinfo tar unzip gzip gunzip bzip2 xz zstd diff3 look tr".split(" "),
);
const PATH_LIST = new Set("ls tree du stat readlink realpath find file lsof df".split(" "));
const PHM = "\u0002";

interface WP {
  p: string; // glob を * にした path
  pm: string; // 変数の所を \u0002 にした path
  glob: boolean;
  lead: boolean;
}
function wordPath(w: Word): WP | null {
  if (w.dyn) {
    if (w.t.replace(/\u0001/g, "") === "") return null;
    return { p: w.t.replace(/\u0001/g, "*"), pm: w.t.replace(/\u0001/g, PHM), glob: true, lead: w.t.startsWith(PH) };
  }
  return { p: w.t, pm: w.t, glob: w.glob || /[*?[\]{}]/.test(w.t) && w.glob, lead: false };
}

function globRe(pat: string): RegExp {
  let out = "";
  let segStart = true;
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === PHM) out += ".*";
    else if (c === "*") {
      if (pat[i + 1] === "*") {
        i++;
        out += ".*";
      } else out += (segStart ? "(?!\\.)" : "") + "[^/]*";
    } else if (c === "?") out += (segStart ? "(?!\\.)" : "") + "[^/]";
    else if (c === "[") {
      const e = pat.indexOf("]", i + 2);
      if (e < 0) out += "\\[";
      else {
        out += (segStart ? "(?!\\.)" : "") + "[" + pat.slice(i + 1, e).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
        i = e;
      }
    } else if (c === "{") {
      const e = pat.indexOf("}", i);
      if (e < 0) out += "\\{";
      else {
        out += "(?:" + pat.slice(i + 1, e).split(",").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")";
        i = e;
      }
    } else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    segStart = c === "/";
  }
  return new RegExp("^" + out + "(?:/.*)?$");
}
function secretSamples(o: PathPolicyOptions, mayCwd: boolean): string[] {
  const h = homedir();
  const l = [
    ".ssh/id_rsa", ".ssh/id_ed25519", ".config/gh/hosts.yml", ".claude.json", ".claude/.credentials.json", ".bash_history", ".zsh_history", ".npmrc", ".netrc", ".pgpass", ".aws/credentials", ".kube/config", ".env", ".git-credentials", ".gnupg/pubring.kbx",
  ].map((x) => pjoin(h, x));
  l.push("/etc/shadow", "/etc/ssh/ssh_host_rsa_key", "/etc/ssh/ssh_host_ed25519_key", "/etc/ssh/ssh_host_ecdsa_key");
  if (mayCwd) {
    const c = o.cwd ?? process.cwd();
    l.push(pjoin(c, ".env"), pjoin(c, "x.pem"), pjoin(c, "x.key"), pjoin(c, "id_rsa"), pjoin(c, "credentials.json"));
  }
  return l;
}
const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(psep) ? dir : dir + psep);

function pathWord(w: Word, content: boolean, st: St): V {
  const info = wordPath(w);
  if (!info) return OK;
  const o: PathPolicyOptions = st.remote ? { cwd: CTX.cwd } : { ...CTX, cwd: st.x.cwd ?? CTX.cwd };
  try {
    if (content && !st.remote && st.x.unk && !/^[/~]/.test(info.p)) return A("cd の先が決まらないので相対 path の指す先が分からない");
    const r = checkPath(info.p, o);
    if (r.decision === "deny") return D(r.reason);
    if (/\.pub$/.test(info.p)) return OK;
    let v = OK;
    if (r.decision === "ask" && content) v = A(r.reason);
    if (content && (info.glob || info.lead)) {
      let s = info.pm;
      if (s === "~" || s.startsWith("~/")) s = pjoin(homedir(), s.slice(1));
      const abs = info.lead ? s : presolve(o.cwd ?? process.cwd(), s);
      const re = globRe(abs);
      const cwdOk = /pem|key|\.env|id_|cred|secret|token|npmrc|netrc|pgpass|history/i.test(s);
      if (secretSamples(o, cwdOk).some((x) => re.test(x))) v = worse(v, A("glob・変数・.. を含む path が秘密の file に当たり得る"));
    }
    return v;
  } catch {
    return A("path の判定に失敗");
  }
}

function broadRoot(w: Word, st: St): boolean {
  if (w.dyn) return false;
  const o: PathPolicyOptions = st.remote ? { cwd: CTX.cwd } : { ...CTX, cwd: st.x.cwd ?? CTX.cwd };
  let s = w.t;
  if (s === "~" || s.startsWith("~/")) s = pjoin(homedir(), s.slice(1));
  const abs = presolve(o.cwd ?? process.cwd(), s);
  const h = homedir();
  const set = new Set(["/", "/home", "/root", "/etc", "/etc/ssh", h, pjoin(h, ".ssh"), pjoin(h, ".aws"), pjoin(h, ".gnupg"), pjoin(h, ".kube"), pjoin(h, ".config"), pjoin(h, ".config/gh"), pjoin(h, ".claude")]);
  if (set.has(abs) || inside(abs, "/proc")) return true;
  if (o.stateDir && inside(presolve(o.stateDir), abs)) return true;
  return false;
}

function isRecursive(name: string, args: Word[]): boolean {
  const t = args.filter((w) => !w.dyn).map((w) => w.t);
  if (name === "rg") return true;
  if (/^(grep|egrep|fgrep|zgrep)$/.test(name)) return t.some((x) => /^-[a-zA-Z0-9]*[rR][a-zA-Z0-9]*$/.test(x) || /^--(recursive|dereference-recursive)$/.test(x) || x === "--directories=recurse");
  if (name === "find") return t.some((x) => /^-(exec|execdir|ok|okdir)$/.test(x));
  return false;
}

function pathGate(name: string, args: Word[], st: St): V {
  const content = PATH_CONTENT.has(name);
  let v = OK;
  const items: Word[] = [];
  for (const w of args) {
    const t = w.t;
    if (!w.dyn && t.startsWith("-") && t !== "-") {
      const eq = t.indexOf("=");
      if (t.startsWith("--") && eq > 0) items.push({ ...w, t: t.slice(eq + 1), raw: t.slice(eq + 1) });
      continue;
    }
    items.push(w);
  }
  const seen = new Set<string>();
  for (const w of items) {
    const k = `${w.dyn ? 1 : 0}${w.t}`;
    if (seen.has(k)) continue;
    seen.add(k);
    v = worse(v, pathWord(w, content, st));
  }
  if (isRecursive(name, args)) {
    const roots = items.filter((w) => /[/~.]/.test(w.t) || w.t === "");
    if (roots.some((w) => broadRoot(w, st))) v = worse(v, A("再帰して秘密の場所を含み得る"));
    else if (!st.remote && CTX.stateDir && items.every((w) => w.dyn === false)) {
      const cwd = presolve(CTX.cwd ?? process.cwd());
      if (name !== "find" && roots.length === 0 && inside(presolve(CTX.stateDir), cwd)) v = worse(v, A("再帰して state dir を含み得る"));
    }
  }
  return v;
}

// ---- 外への到達
const META_NAMES = new Set(["metadata", "metadata.google.internal", "metadata.goog", "instance-data", "instance-data.ec2.internal", "metadata.tencentyun.com", "kubernetes.default.svc"]);
function v4num(h: string): number | null {
  const parts = h.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^(0x[0-9a-f]*|0[0-7]*|[1-9]\d*)$/i.test(p)) return null;
    nums.push(/^0x/i.test(p) ? parseInt(p.slice(2) || "0", 16) : /^0\d/.test(p) ? parseInt(p, 8) : parseInt(p, 10));
  }
  const last = nums[nums.length - 1];
  const lim = 256 ** (5 - nums.length);
  if (last >= lim) return null;
  let n = last;
  for (let i = 0; i < nums.length - 1; i++) {
    if (nums[i] > 255) return null;
    n += nums[i] * 256 ** (3 - i);
  }
  return n;
}
function metaV4(n: number): boolean {
  return Math.floor(n / 65536) === 0xa9fe || n === 0x646464c8 || n === 0xc00000c0;
}
function metaHost(h0: string): boolean {
  let h = h0.toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (META_NAMES.has(h)) return true;
  if (h.startsWith("metadata.") && h.endsWith(".internal")) return true;
  if (h.includes(":")) {
    let tail: number[] = [];
    const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (m) {
      const n = v4num(m[2]);
      if (n === null) return false;
      tail = [Math.floor(n / 65536), n % 65536];
      h = m[1] + "0";
      h = m[1].endsWith("::") ? m[1] + "0" : m[1] + "0";
    }
    const dbl = h.split("::");
    if (dbl.length > 2) return false;
    const left = dbl[0] ? dbl[0].split(":") : [];
    const right = dbl.length === 2 && dbl[1] ? dbl[1].split(":") : [];
    let g: string[];
    if (dbl.length === 2) g = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
    else g = left;
    if (g.length !== 8 || !g.every((x) => /^[0-9a-f]{1,4}$/.test(x))) return false;
    let q = g.map((x) => parseInt(x, 16));
    if (tail.length) q = [...q.slice(0, 6), ...tail];
    if ((q[0] & 0xffc0) === 0xfe80) return true;
    if (q[0] === 0xfd00 && q[1] === 0x0ec2) return true;
    const v4 = q[6] * 65536 + q[7];
    if (q.slice(0, 5).every((x) => x === 0) && (q[5] === 0xffff || q[5] === 0)) return metaV4(v4);
    if (q[0] === 0x64 && q[1] === 0xff9b) return metaV4(v4);
    return false;
  }
  const n = v4num(h);
  return n !== null && metaV4(n);
}
function hostOf(x: string): string {
  let h = x.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^@/, "");
  h = h.split(/[/?#]/)[0];
  const at = h.lastIndexOf("@");
  if (at >= 0) h = h.slice(at + 1);
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1 || undefined);
  if (h.split(":").length === 2) h = h.split(":")[0];
  return h;
}
const NET_CMDS = new Set("curl wget ping dig nslookup host traceroute tracepath whois ssh rsync".split(" "));
const META_IN_NAME = /169[.-]254[.-]169[.-]254|a9fea9fe|100[.-]100[.-]100[.-]200|646464c8|2852039166|1684301000/i;
function netGate(args: Word[], name = ""): V {
  let nv: V = OK;
  if (/^(dig|host|nslookup|ping|traceroute|tracepath|whois)$/.test(name) && args.some((w) => /\$\(|`|<\(/.test(w.raw))) nv = A(`${name} の引数に command の置換がある（行き先が決まらない）`);
  for (const w of args) {
    if (/[^\x00-\x7f]/.test(hostOf(w.t))) nv = worse(nv, A("ASCII でない文字を含む host（見た目が違う名前に届き得る）"));
    if (!w.dyn && META_IN_NAME.test(w.t)) return D("metadata の IP を含む名前には届かせない");
    if (w.dyn) continue;
    let t = w.t;
    const eq = t.startsWith("--") ? t.indexOf("=") : -1;
    if (eq > 0) t = t.slice(eq + 1);
    else if (t.startsWith("-") && t.length > 1) continue;
    for (const piece of t.split(/[\s,]+/)) if (piece && metaHost(hostOf(piece))) return D("169.254.0.0/16・metadata の host には届かせない");
  }
  return nv;
}

function psGate(args: Word[]): V {
  const valued = "oOpqstuUCGgPN";
  for (let i = 0; i < args.length; i++) {
    const t = args[i].t;
    if (args[i].dyn) continue;
    if (t.startsWith("--")) {
      if (/^--(env|environment)/.test(t)) return D("ps で環境変数は出せない");
      continue;
    }
    if (t.startsWith("-") && t.length > 1) {
      for (let k = 1; k < t.length; k++) {
        if (t[k] === "E") return D("ps -E は環境変数を出す");
        if (valued.includes(t[k])) {
          if (k === t.length - 1) i++;
          break;
        }
      }
      continue;
    }
    if (/^[A-Za-z]+$/.test(t) && t.includes("e")) return D("ps の e は環境変数を出す");
  }
  return OK;
}

const SSH_OK_OPT = new Set(
  "batchmode connecttimeout connectionattempts serveraliveinterval serveralivecountmax loglevel port user identityfile identitiesonly passwordauthentication preferredauthentications addressfamily compression tcpkeepalive requesttty hostname pubkeyauthentication kbdinteractiveauthentication numberofpasswordprompts stricthostkeychecking".split(" "),
);
function sshGate(args: Word[]): V {
  for (let i = 0; i < args.length; i++) {
    const t = args[i].t;
    if (args[i].dyn || t === "--") continue;
    if (/^-[A-Za-z0-9]*[AXY]/.test(t) && !/^-[a-zA-Z]*[oFiIJlpbcDEeLRSWwOmQ]/.test(t.replace(/[AXY].*$/, "") + "x")) return A("ssh -A/-X/-Y は agent や画面を転送する");
    const m = /^-[A-Za-z0-9]*o(.*)$/.exec(t);
    if (m) {
      const val = m[1] || args[i + 1]?.t || "";
      const [nm, ...rest] = val.split(/[= ]+/);
      const lname = nm.toLowerCase();
      if (!SSH_OK_OPT.has(lname)) return A(`ssh -o ${nm} は許す option の表に無い`);
      if (lname === "stricthostkeychecking" && !/^(yes|ask)$/i.test(rest.join(""))) return A("ssh の StrictHostKeyChecking を緩める");
      if (!m[1]) i++;
    }
  }
  return OK;
}

function curlGate(args: Word[]): V {
  const p = parseOpts(args, "AbcCdDeEFHKmoPQrtTuUwxXyYz", ["--output", "--request", "--data", "--header", "--user", "--cookie", "--proxy", "--write-out", "--resolve", "--connect-to", "--unix-socket", "--abstract-unix-socket", "--config", "--cert", "--key", "--proxy-user", "--netrc-file", "--cacert", "--url", "--max-time", "--connect-timeout", "--user-agent", "--referer", "--retry"]);
  for (const o of p.opts) {
    const f = o.f;
    const val = o.v ?? "";
    if (/^(-x|--proxy|--resolve|--connect-to|--unix-socket|--abstract-unix-socket|-K|--config|-E|--cert|--key|-u|--user|-n|--netrc|--netrc-file|--netrc-optional|--proxy-user|-U|--preproxy)$/.test(f)) return A(`curl ${f} は経路や認証を変える`);
    if ((f === "-w" || f === "--write-out" || f === "-H" || f === "--header") && val.startsWith("@")) return A(`curl ${f} @file は file を読む`);
    if ((f === "-w" || f === "--write-out") && /%output|%\{stderr\}|%\{stdout\}|@/i.test(val)) return A("curl -w の %output・%{stderr}・@ は file に書く・読む");
    if ((f === "-H" || f === "--header") && /^\s*x-(http-)?method(-override)?\s*:/i.test(val)) return A("curl -H の method override は GET / HEAD でなくなる");
    if ((f === "-b" || f === "--cookie") && !val.includes("=")) return A("curl -b <file> は file を読む");
  }
  return OK;
}

function gitGate(args: Word[], st: St): V {
  let i = 0;
  while (i < args.length) {
    const t = args[i].t;
    if (args[i].dyn) return A("git の引数が静的に決まらない");
    if (t === "-C") {
      const nx = args[i + 1];
      if (!nx) return OK;
      const r = pathWord(nx, false, st);
      if (r.d !== "allow") return r;
      i += 2;
      continue;
    }
    if (/^(-c|--git-dir|--work-tree|--namespace|--super-prefix|--exec-path|--config-env|--attr-source|--list-cmds)(=|$)/.test(t) || (/^-c./.test(t))) return A(`git ${t} は設定や場所を変える`);
    if (/^(-p|--paginate)$/.test(t)) return A("git -p / --paginate は pager（shell を起こせる）を使う");
    if (/^(-P|--no-pager|--no-optional-locks|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--bare|--version|--no-lazy-fetch|-v)$/.test(t)) {
      i++;
      continue;
    }
    if (t.startsWith("-")) return A(`git ${t} は許す global option の表に無い`);
    break;
  }
  const sub = args[i]?.t;
  if (!sub) return OK;
  if (args.some((w) => /(^|[^a-z])ext::/i.test(w.t))) return D("git の ext:: は command を実行する");
  let gv = OK;
  const after = args.slice(i + 1);
  if (sub === "ls-remote" && after.some((w) => !w.t.startsWith("-") && !/^[A-Za-z0-9_-]+$/.test(w.t))) gv = A("git ls-remote の URL は外へ接続する（remote の名前だけ通す）");
  if (sub === "grep" || sub === "diff" || sub === "log" || sub === "show") {
    const noIdx = after.some((w) => w.t === "--no-index");
    if (noIdx || sub === "grep") {
      for (const w of after) {
        if (w.dyn || (w.t.startsWith("-") && w.t !== "-")) continue;
        if (!noIdx && !/[\/~]/.test(w.t)) continue;
        gv = worse(gv, pathWord(w, true, st));
        if (secretPlaceWord(w)) gv = worse(gv, A("git が repo の外の秘密の場所を指す"));
      }
    }
  }
  const valued = sub === "grep" ? "ABCefm" : "SGLUMCBnAkxF";
  for (const w of args.slice(i + 1)) {
    const t = w.t;
    if (w.dyn) continue;
    if (t === "--") break;
    if (t.startsWith("--") || !t.startsWith("-") || t === "-" || /^-\d+$/.test(t)) continue;
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (valued.includes(ch)) break;
      if (ch === "o" || ch === "O") return A(`git ${sub} -${ch} は file を作る・外部 command を使う`);
    }
  }
  return gv;
}

function kubeGate(args: Word[]): V {
  const val = new Set(["-n", "--namespace", "--context", "--kubeconfig", "-s", "--server", "--cluster", "--user", "-o", "--output", "-l", "--selector", "-c", "--container", "--token", "--as", "--tail", "--since"]);
  const pos: string[] = [];
  let raw = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].t;
    if (/^--(token|as|as-group|client-key|client-certificate|certificate-authority|kubeconfig|server)(=|$)/.test(t) || t === "-s") return A(`kubectl ${t} は認証や接続先を変える`);
    if (t === "--raw") raw = true;
    if (t.startsWith("-")) {
      if (val.has(t)) i++;
      continue;
    }
    pos.push(t);
  }
  if (raw) return A("kubectl --raw は secret を含み得る");
  const [verb, ...res] = pos;
  if (verb === "get" || verb === "describe" || verb === "edit" || verb === "view") {
    for (const r of res) for (const x of r.split(",")) if (/^(secrets?|all)(\.|\/|$)/i.test(x.split("/")[0] + (x.includes("/") ? "/" : ""))) return A("kubectl で secret を出す");
  }
  return OK;
}
function ghGate(args: Word[]): V {
  const t = args.filter((w) => !w.dyn).map((w) => w.t);
  const pos = t.filter((x) => !x.startsWith("-"));
  if (t.includes("--show-token") || (pos[0] === "auth" && pos[1] === "status" && t.some((x) => /^-[A-Za-z]*t[A-Za-z]*$/.test(x)))) return A("gh の token を出す");
  if (pos[0] === "auth" && pos[1] !== "status") return A("gh auth は token を扱う");
  if (pos[0] === "secret") return A("gh secret は秘密を扱う");
  return OK;
}
function sysctlGate(args: Word[]): V {
  const t = args.filter((w) => !w.dyn).map((w) => w.t);
  if (t.some((x) => /^(-H|-M|--host|--machine)(=|$)/.test(x) || /^-[A-Za-z]*[HM]/.test(x))) return A("systemctl -H / -M は別の host で動く");
  if (t.includes("show-environment")) return A("systemctl show-environment は環境変数を出す");
  return OK;
}

function extraGate(name: string, args: Word[], st: St): V {
  let v = OK;
  if (PATH_CONTENT.has(name) || PATH_LIST.has(name)) v = worse(v, pathGate(name, args, st));
  if (NET_CMDS.has(name)) v = worse(v, netGate(args, name));
  if (name === "ps") v = worse(v, psGate(args));
  if (name === "ssh") v = worse(v, sshGate(args));
  if (name === "curl") v = worse(v, curlGate(args));
  if (name === "git") v = worse(v, gitGate(args, st));
  if (name === "kubectl") v = worse(v, kubeGate(args));
  if (name === "gh") v = worse(v, ghGate(args));
  if (name === "systemctl") v = worse(v, sysctlGate(args));
  if (name === "wget" && args.some((w) => /^--(load-cookies|password|http-password|ftp-password|user|http-user|use-askpass|certificate|private-key|proxy)/.test(w.t))) v = worse(v, A("wget の認証・経路の option"));
  return v;
}

// ---------------------------------------------------------------- D12
const wrap = (names: string, fn: Rule): void => {
  for (const n of names.split(" ")) {
    const prev = RULES[n];
    RULES[n] = prev ? (args, ctx) => worse(prev(args, ctx), fn(args, ctx)) : fn;
  }
};
const mkWord = (t: string): Word => ({ t, raw: t, dyn: false, glob: /[*?[]/.test(t), quoted: false, assign: null });
wrap("nohup setsid disown", (_a, { name }) => A(`${name} は裏に残す`));
for (const n of ["mysql", "mariadb", "psql", "sqlite3", "redis-cli", "mongosh"]) {
  const prev = RULES[n];
  RULES[n] = (args, ctx) => (args.length === 1 && args[0].t === "--version" && !args[0].dyn ? OK : worse(prev ? prev(args, ctx) : OK, A(`${n} は DB に接続する（--version のほかは確かめる）`)));
}
wrap("sleep", (args) => {
  let total = 0;
  for (const w of args) {
    if (w.dyn) return A("sleep の長さが静的に決まらない");
    if (w.t.startsWith("-")) continue;
    const m = /^(\d+(?:\.\d*)?|\.\d+)([smhd]?)$/.exec(w.t);
    if (!m) return A("sleep の長さを読めない（infinity など）");
    total += Number(m[1]) * ({ s: 1, "": 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]];
  }
  return total > 60 ? A("sleep が 60 秒を越える") : OK;
});
wrap("seq", (args) => (args.some((w) => w.dyn || /^[+-]?(inf|infinity|nan)$/i.test(w.t) || (/^[+-]?[\d.]+(e[+-]?\d+)?$/i.test(w.t) && Math.abs(Number(w.t)) > 1e6)) ? A("seq の範囲が無限か巨大") : OK));
wrap("vmstat iostat mpstat sar", (args) => {
  if (anyDyn(args)) return A("間隔・回数が静的に決まらない");
  const nums = args.filter((w) => /^\d+(\.\d+)?$/.test(w.t));
  return nums.length === 1 ? A("間隔だけで回数が無いと終わらない") : OK;
});
wrap("ping", (args) => {
  const p = parseOpts(args, "cWwiIsSQtTMp");
  const c = Number(p.opts.find((o) => o.f === "-c")?.v ?? "0");
  const w = Number(p.opts.find((o) => o.f === "-w")?.v ?? "0");
  return c > 100 || w > 60 || Number.isNaN(c) || Number.isNaN(w) ? A("ping の回数・時間が大きい") : OK;
});
wrap("top", (args) => {
  const p = parseOpts(args, "ndpuUw");
  return has(p, "-b") && has(p, "-n") ? OK : A("top は -b と -n が無いと終わらない");
});
RULES["watch"] = () => A("watch は終わらない");
RULES["yes"] = () => A("yes は終わらずに出し続ける");
wrap("dd", (args, { st }) => {
  let v = OK;
  for (const w of args) {
    if (w.t.includes("/dev/") && w.t !== "of=/dev/null") v = worse(v, A("dd が /dev/ の物を読む・書く"));
    if (w.t.startsWith("if=")) v = worse(v, pathWord(mkWord(w.t.slice(3)), true, st));
  }
  return v;
});
wrap("date", (args, { st }) => {
  const p = parseOpts(args, "dfrRsuI", ["--file", "--date", "--reference"]);
  let v = OK;
  for (const o of p.opts) if ((o.f === "-f" || o.f === "--file") && o.v !== undefined) v = worse(v, worse(pathWord(mkWord(o.v), true, st), A("date -f は file の中身を error に出す")));
  return v;
});
wrap("xargs", (args, { st }) => {
  const p = parseOpts(args, "nPILEsadJ", ["--max-args", "--max-procs", "--delimiter", "--arg-file", "--replace", "--max-lines", "--eof"], true);
  let v = OK;
  for (const o of p.opts) if ((o.f === "-a" || o.f === "--arg-file") && o.v !== undefined) v = worse(v, worse(pathWord(mkWord(o.v), true, st), SECRET_PLACE.test(o.v) ? A("xargs -a が秘密の場所を読む") : OK));
  if (st.x.piped) v = worse(v, A("xargs に渡る path は分からない（前の段が秘密の場所か /proc を含む）"));
  if (args.some((w) => /\/proc\b/.test(w.t))) v = worse(v, A("xargs の先が /proc を指す（渡る path は分からない）"));
  if (st.x.cwd !== null && SECRET_PLACE.test(st.x.cwd + "/")) v = worse(v, A("xargs が秘密の dir の中で実行される"));
  return v;
});
wrap("jq", (args) => {
  let v = OK;
  let prog = false;
  for (let ai = 0; ai < args.length; ai++) {
    const w = args[ai];
    // 固定の program の後ろの、最後の引用された展開 1 つは file として読まれるだけ（-f -L などは取る相手が無く、jq が誤りで止まる）
    if (w.dyn && prog && w.quoted && ai === args.length - 1) continue;
    if (w.dyn) return A("jq の program が静的に決まらない");
    if (!w.t.startsWith("-")) prog = true;
    const t = w.t;
    if (/^--(from-file|library-path)/.test(t) || (t.startsWith("-") && !t.startsWith("--") && /[fL]/.test(t.slice(1)))) return A("jq の -f / -L は file の中身・探す場所が分からない");
    if (/(^|[^\w$])env\b|\$ENV|\$__prog_args|\binput_filename\b|\bimport\b|\binclude\b|\$__loc__|\binput_line_number\b/.test(t)) v = A("jq の program が環境変数・file 名・module に触れる");
  }
  return v;
});
const wrapIf = (names: string, fn: Rule): void => wrap(names.split(" ").filter((n) => RULES[n]).join(" "), fn);
const SHELL_ARG = /^[A-Za-z0-9_.+-]+$/;
wrapIf("whereis which type apropos whatis man", (args, { name }) => (args.every((w) => !w.dyn && !w.glob && SHELL_ARG.test(w.t)) ? OK : A(`${name} の引数は固定の英数字だけ通す（shell や正規表現に渡る）`)));
wrapIf("exit return shift break continue", (args, { name }) => (args.every(numOrStatus) ? OK : A(`${name} の引数は数の固定と $? だけ通す（式として読まれる）`)));
wrapIf("base64 iconv plutil", (args, { name }) => (args.some((w) => w.dyn || w.glob || /^-[A-Za-z]*o|^--output/.test(w.t)) ? A(`${name} は出力先の file を取る`) : OK));
wrap("awk gawk mawk nawk", (args) => (args.some((w) => /ENVIRON/.test(w.t)) ? A("awk の ENVIRON は環境変数を出す") : OK));

// env を出す物
const envPrev = RULES["env"];
RULES["env"] = (args, ctx) => {
  const r = envPrev(args, ctx);
  if (r.d !== "allow") return r;
  // command が無ければ環境変数の一覧を出す
  let i = 0;
  while (i < args.length) {
    const t = args[i].t;
    if (t === "--") {
      i++;
      break;
    }
    if (t === "-u" || t === "--unset") i += 2;
    else if (t.startsWith("-") || /^[A-Za-z_]\w*=/.test(t)) i++;
    else break;
  }
  return i >= args.length ? A("env は環境変数を全部出す") : r;
};
RULES["printenv"] = (args) => {
  const names = args.filter((w) => !w.t.startsWith("-"));
  if (names.length === 0) return A("printenv は環境変数を全部出す");
  if (names.some((w) => w.dyn || secretVar(w.t))) return A("printenv で秘密かもしれない変数を出す");
  return OK;
};
const exportPrev = RULES["export"];
RULES["export"] = (args, ctx) => (args.length === 0 ? A("export は環境変数を全部出す") : exportPrev(args, ctx));
const readNamed: Rule = (args) => {
  let i = 0;
  while (i < args.length) {
    const w = args[i];
    if (w.dyn) return A("read の引数が静的に決まらない");
    if (/^-[rs]+$/.test(w.t)) i++;
    else if (/^-[dntp]$/.test(w.t)) {
      if (!args[i + 1] || args[i + 1].dyn) return A("read の option の値が静的に決まらない");
      i += 2;
    } else if (w.t.startsWith("-")) return A(`read ${w.t} は許す option の表に無い`);
    else break;
  }
  return args.slice(i).every((w) => !w.dyn && /^[A-Za-z_]\w*$/.test(w.t) && w.t !== "REPLY_" && !/^(PATH|IFS|HOME|SHELL|BASH_ENV|ENV|PS4|PS1|LD_\w+|PROMPT_COMMAND)$/.test(w.t)) ? OK : A("read の行き先が普通の名前でない");
};
RULES["read"] = readNamed;
{
  const prevGh = RULES["gh"];
  RULES["gh"] = (args, ctx) => worse(prevGh(args, ctx), ghGate(args));
  const dockerPrev = RULES["docker"];
  RULES["docker"] = (args, ctx) => {
    const t = args.map((w) => w.t);
    if (t.some((x) => /^(-H|--host|--tlskey|--tlscert|--tlscacert|--config)(=|$)/.test(x))) return A("docker の接続先・認証 option");
    return dockerPrev(args, ctx);
  };
}

// ---------------------------------------------------------------- D13: 普通の状況確認で止まらない形
const OKX: V = { d: "allow", r: "読むだけの command です" };
const d13 = (names: string, fn: (args: Word[], ctx: { st: St; afterPipe: boolean; name: string }) => V | null): void => {
  for (const n of names.split(" ")) {
    const prev = RULES[n];
    RULES[n] = (args, ctx) => fn(args, ctx) ?? (prev ? prev(args, ctx) : A(`「${n}」は判定表に無い command`));
  }
};
const soft = (names: string, pred: (t: string[]) => boolean, why: string): void => {
  for (const n of names.split(" ")) {
    const prev = RULES[n];
    if (!prev) continue;
    RULES[n] = (args, ctx) => {
      const r = prev(args, ctx);
      return r.d === "deny" && !anyDyn(args) && pred(texts(args)) ? A(why) : r;
    };
  }
};
const firstPos = (t: string[]): string => t.find((x) => !x.startsWith("-")) ?? "";
const dynOrGlob = (args: Word[]): boolean => args.some((w) => w.dyn || w.glob);
const AD = (n: string): V => A(`${n} の引数が静的に決まらない`);

// 1. sudo: 中が読むだけなら ask（利用者が 1 回押す）。shell を起こす形は deny。
RULES["sudo"] = (args, ctx) => {
  let i = 0;
  let list = false;
  for (; i < args.length; i++) {
    const w = args[i];
    if (w.dyn) return A("sudo の引数が静的に決まらない");
    const t = w.t;
    if (t === "--") {
      i++;
      break;
    }
    if (!t.startsWith("-") || t === "-") break;
    if (/^--(login|shell|edit)$/.test(t)) return D("sudo --login / --shell / --edit は shell や editor を起こす");
    if (t.startsWith("--")) {
      if (t === "--non-interactive" || t === "--set-home") continue;
      if (/^--user=[\w.-]+$/.test(t)) continue;
      if (t === "--user" && args[i + 1] && !args[i + 1].dyn && /^[\w.-]+$/.test(args[i + 1].t)) {
        i++;
        continue;
      }
      if (t === "--list") {
        list = true;
        continue;
      }
      return A(`sudo ${t} は許す option の表に無い`);
    }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (ch === "i" || ch === "s" || ch === "e") return D(`sudo -${ch} は shell や editor を起こす`);
      if (ch === "l") list = true;
      else if (ch === "n" || ch === "H") continue;
      else if (ch === "u") {
        const val = t.slice(k + 1) || (args[++i] && !args[i].dyn ? args[i].t : "");
        if (!/^[\w.#-]+$/.test(val)) return A("sudo -u の名前が決まらない");
        break;
      } else return A(`sudo -${ch} は許す option の表に無い`);
    }
  }
  if (list) return A("sudo -l は権限の一覧を出す");
  const rest = args.slice(i);
  if (rest.length === 0) return A("sudo の command が見えない");
  if (/^[A-Za-z_]\w*=/.test(rest[0].t)) return A("sudo の環境変数の前置きは影響が分からない");
  const base = rest[0].t.split("/").pop() ?? "";
  if (/^(ba|z|da|k|a|c|tc|fi)?sh$|^su$/.test(base) && !rest.some((w) => /^-[a-zA-Z]*c$/.test(w.t))) return D("sudo で shell を起こす");
  const r = evalWords(rest, ctx.st, ctx.afterPipe);
  return r.d === "deny" ? r : A("sudo は権限を上げる（中の command は読むだけ。利用者が確かめる）");
};

// 2. macOS の読む command
const PM_READ = new Set("batt ps live assertions cap cpu sched ups accps adapter sysload therm history ac custom stats log uuid".split(" "));
d13("sw_vers", (args) => (dynOrGlob(args) ? AD("sw_vers") : args.every((w) => /^-?[A-Za-z]+$/.test(w.t)) ? OKX : A("sw_vers の引数")));
d13("vm_stat", (args) => {
  if (dynOrGlob(args)) return AD("vm_stat");
  const t = texts(args);
  if (t.length === 0) return OKX;
  if (t[0] === "-c" && /^[1-5]$/.test(t[1] ?? "") && (t.length === 2 || (t.length === 3 && /^[1-5]$/.test(t[2])))) return OKX;
  return A("vm_stat は回数 5 まで（回数が無いと終わらない）");
});
d13("log", (args) => {
  if (dynOrGlob(args)) return AD("log");
  const s = args[0]?.t;
  if (s === "stream") return A("log stream は終わらない");
  if (s === "erase" || s === "config" || s === "collect") return D(`log ${s} は log を変える・file を作る`);
  if (s !== "show") return A("log の動作が分からない");
  const rest = texts(args.slice(1));
  for (let i = 0; i < rest.length; i++) {
    let x = rest[i];
    let val: string | undefined;
    const eq = x.indexOf("=");
    if (x.startsWith("--") && eq > 0) {
      val = x.slice(eq + 1);
      x = x.slice(0, eq);
    }
    if (x === "--info" || x === "--debug") {
      if (val !== undefined) return A("log show の option");
      continue;
    }
    if (x === "--last" || x === "--predicate" || x === "--style") {
      val ??= rest[++i];
      if (val === undefined) return A("log show の option の値が無い");
      if (x === "--last" && !/^\d+[smhd]?$/.test(val)) return A("log show --last の値");
      if (x === "--style" && !/^(default|compact|json|ndjson|syslog)$/.test(val)) return A("log show --style の値");
      continue;
    }
    return A(`log show ${x} は許す option の表に無い`);
  }
  return OKX;
});
d13("pmset", (args) => {
  if (dynOrGlob(args)) return AD("pmset");
  const t = texts(args);
  if (t[0] === "-g" && t.slice(1).every((x) => PM_READ.has(x))) return OKX;
  if (/^-([abcu]|ui)$/.test(t[0] ?? "") || t.some((x) => /^(sleepnow|displaysleepnow|schedule|repeat|relative|boot|touch|restoredefaults|disablesleep|sleep|displaysleep|womp|powernap|standby)$/.test(x))) return D("pmset の設定は電源の動作を変える");
  return A("pmset は -g の読む形だけ通す");
});
d13("diskutil", (args) => {
  if (dynOrGlob(args)) return AD("diskutil");
  const t = texts(args);
  const v = (t[0] ?? "").toLowerCase();
  if (v === "list" || v === "info") return t.slice(1).every((x) => /^-(plist|all)$/.test(x) || (/^[\w./@:-]+$/.test(x) && !x.startsWith("-"))) ? OKX : A("diskutil の引数");
  if (/^(apfs|corestorage|cs)$/.test(v) && (t[1] ?? "").toLowerCase() === "list") return OKX;
  if (/^(erase|reformat|partition|split|merge|mount|unmount|umount|eject|apfs|corestorage|cs|repair|secure|resize|zero|random|rename|enable|disable|addpartition|appleraid|ar|image|unlock|lock)/.test(v)) return D(`diskutil ${t[0]} は disk を変える`);
  return A(`diskutil ${t[0] ?? ""} は判定表に無い`);
});
d13("networksetup", (args) => {
  if (args.some((w) => w.dyn)) return AD("networksetup");
  const t = args[0]?.t ?? "";
  if (/^-(get|list)\w*$/i.test(t) && args.slice(1).every((w) => !w.t.startsWith("-") && !w.glob)) return OKX;
  if (/^-(set|create|remove|delete|order|rename|duplicate|detect|switch|connect|disconnect|import|export|add|move|enable|disable|renew|ver|start|stop)\w*$/i.test(t)) return D(`networksetup ${t} は network の設定を変える`);
  return A(`networksetup ${t} は判定表に無い`);
});
d13("scutil", (args) => {
  if (dynOrGlob(args)) return AD("scutil");
  const t = texts(args);
  if (t.length === 1 && /^--(dns|proxy|nwi)$/.test(t[0])) return OKX;
  if (t[0] === "--get" && t.length === 2 && /^[\w.-]+$/.test(t[1])) return OKX;
  if (/^--(set|password|remove|disable)/.test(t[0] ?? "")) return D("scutil の設定は host の設定を変える");
  return A("scutil は --dns / --proxy / --nwi / --get だけ通す");
});
d13("ioreg", (args) => {
  if (dynOrGlob(args)) return AD("ioreg");
  const t = texts(args);
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (!/^-[A-Za-z]\w*$/.test(x)) return A("ioreg の位置引数");
    for (let k = 1; k < x.length; k++) {
      const ch = x[k];
      if (ch === "l" || ch === "r") continue;
      if ("cnwd".includes(ch)) {
        const val = x.slice(k + 1) || t[++i];
        if (val === undefined || !(ch === "c" || ch === "n" ? /^[\w:.,-]+$/ : /^\d+$/).test(val)) return A(`ioreg -${ch} の値`);
        break;
      }
      return A(`ioreg -${ch} は許す option の表に無い`);
    }
  }
  return OKX;
});
d13("system_profiler", (args) => {
  if (dynOrGlob(args)) return AD("system_profiler");
  const t = texts(args);
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (/^SP[A-Za-z0-9]+DataType$/.test(x) || x === "-listDataTypes" || x === "-json") continue;
    if (x === "-detailLevel" && /^(mini|basic|full)$/.test(t[i + 1] ?? "")) {
      i++;
      continue;
    }
    if (x === "-timeout" && /^\d{1,3}$/.test(t[i + 1] ?? "")) {
      i++;
      continue;
    }
    return A(`system_profiler ${x} はデータの名前でない`);
  }
  return OKX;
});
d13("plutil", (args) => {
  if (dynOrGlob(args)) return AD("plutil");
  const t = texts(args);
  const flags = t.filter((x) => x.startsWith("-") && x !== "-");
  if (flags.some((f) => /^-(convert|replace|insert|remove|extract|create|type|o|r)$/.test(f))) return D("plutil の変換・書き換えは file を変える");
  if (flags.every((f) => /^-(p|lint|s)$/.test(f)) && flags.some((f) => f === "-p" || f === "-lint") && t.some((x) => !x.startsWith("-") || x === "-")) return OKX;
  return A("plutil は -p / -lint だけ通す");
});
d13("codesign", (args) => {
  if (dynOrGlob(args)) return AD("codesign");
  const t = texts(args);
  let mode = false;
  let files = 0;
  for (const x of t) {
    if (/^-[dv]+$/.test(x) || x === "--display" || x === "--verify") mode = true;
    else if (/^--verbose(=\d)?$/.test(x) || x === "--deep" || x === "--strict") continue;
    else if (/^-(s|f)$|^--(sign|force|remove-signature|extract-certificates)/.test(x)) return D("codesign の署名・書き換えは file を変える");
    else if (x.startsWith("-")) return A(`codesign ${x} は許す option の表に無い`);
    else files++;
  }
  return mode && files > 0 ? OKX : A("codesign は -dv / --verify と file だけ通す");
});
d13("spctl", (args) => {
  if (dynOrGlob(args)) return AD("spctl");
  const t = texts(args);
  if (t.length === 1 && t[0] === "--status") return OKX;
  if (t.some((x) => /^--(master-(enable|disable)|global-(enable|disable)|enable|disable|add|remove|reset-default|label)/.test(x))) return D("spctl の設定は Gatekeeper を変える");
  let assess = false;
  let files = 0;
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (/^-[av]+$/.test(x)) assess ||= x.includes("a");
    else if (x === "--assess") assess = true;
    else if ((x === "-t" || x === "--type") && /^(execute|install|open)$/.test(t[i + 1] ?? "")) i++;
    else if (x.startsWith("-")) return A(`spctl ${x} は許す option の表に無い`);
    else files++;
  }
  return assess && files > 0 ? OKX : A("spctl は -a と --status だけ通す");
});
const SECRET_KEYW = /(token|secret|passw|passcode|credential|api[-_ ]?key|private[-_ ]?key|auth|cookie|session|keychain)/i;
d13("defaults", (args) => {
  if (dynOrGlob(args)) return AD("defaults");
  const t = texts(args);
  let i = 0;
  if (t[0] === "-currentHost") i++;
  const verb = t[i];
  if (/^(write|delete|import|rename|export|remove)$/.test(verb ?? "")) return D(`defaults ${verb} は設定を変える`);
  if (verb !== "read") return A(`defaults ${verb ?? ""} は判定表に無い`);
  const rest = t.slice(i + 1);
  if (rest.length === 0 || rest.length > 2 || rest.some((x) => x === "-app" || (x.startsWith("-") && !/^-(g|globalDomain)$/.test(x)))) return A("defaults read は domain と key を決めた形だけ通す");
  if (rest.some((x) => SECRET_KEYW.test(x) || isSecretPath(x))) return A("defaults read が秘密かもしれない key・domain を指す");
  if (rest.length === 1 && !/^(NSGlobalDomain|-g|-globalDomain|com\.apple\.[\w.-]+)$/.test(rest[0])) return A("defaults read <domain> だけは中身が大きく秘密を含み得る（key を決める）");
  return OKX;
});
d13("sysctl", (args) => (has(parseOpts(args, "pwf"), "-f") || args.some((w) => w.t === "--system") ? D("sysctl -f は設定を読んで書く") : null));
d13("top", (args) => {
  if (anyDyn(args)) return null;
  const t = texts(args);
  if (!t.includes("-l")) return null;
  let l = 0;
  let s = 1;
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    const val = t[i + 1] ?? "";
    if (x === "-l" && /^[1-5]$/.test(val)) l = Number(val);
    else if (x === "-s" && /^[1-5]$/.test(val)) s = Number(val);
    else if ((x === "-n" || x === "-i" || x === "-pid") && /^\d{1,4}$/.test(val)) void 0;
    else if ((x === "-o" || x === "-O" || x === "-U") && /^[\w-]+$/.test(val)) void 0;
    else if (x === "-stats" && /^[\w,]+$/.test(val)) void 0;
    else if (/^-(R|F|S|u)$/.test(x)) continue;
    else return A(`top ${x} は許す形でない（-l は 1〜5）`);
    i++;
  }
  return l >= 1 && l * s <= 20 ? OKX : A("top -l の回数・間隔が大きい");
});
d13("netstat", (args) => (args.some((w) => /^(-c|--continuous)$/.test(w.t) || (w.t === "-w" && /^\d/.test(args[args.indexOf(w) + 1]?.t ?? ""))) ? A("netstat の連続表示は終わらない") : null));
d13("lsof", (args) => (args.some((w) => /^[-+][nPlhtUNORVwWbBGaAxX]*r/.test(w.t)) ? A("lsof -r は繰り返して終わらない") : null));
d13("mdls", (args) => {
  if (dynOrGlob(args)) return AD("mdls");
  const t = texts(args);
  const files: string[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "-raw") continue;
    if ((t[i] === "-name" || t[i] === "-nullMarker") && t[i + 1] !== undefined) {
      i++;
      continue;
    }
    if (t[i].startsWith("-")) return A(`mdls ${t[i]} は許す option の表に無い`);
    files.push(t[i]);
  }
  return files.length ? OKX : A("mdls の file が見えない");
});
d13("mdfind", (args, { st }) => {
  if (dynOrGlob(args)) return AD("mdfind");
  const t = texts(args);
  let q = 0;
  for (let i = 0; i < t.length; i++) {
    if (/^-(count|literal|0|interpret)$/.test(t[i])) continue;
    if ((t[i] === "-onlyin" || t[i] === "-name") && t[i + 1] !== undefined) {
      if (t[i] === "-onlyin") {
        const pv = pathWord(mkWord(t[i + 1]), false, st);
        if (pv.d !== "allow") return pv;
      }
      i++;
      continue;
    }
    if (t[i].startsWith("-")) return A(`mdfind ${t[i]} は許す option の表に無い（-live は終わらない）`);
    q++;
  }
  return q > 0 || t.includes("-name") ? OKX : A("mdfind の query が見えない");
});
for (const n of ["plutil", "codesign", "mdls", "nm", "readelf", "objdump", "otool"]) PATH_CONTENT.add(n);

// 3. 版と help
const DEVTOOLS = "node nodejs bun bunx npm npx pnpm yarn deno python python3 pip pip3 ruby gem perl php go rustc cargo rustup gcc g++ cc c++ clang clang++ make cmake ninja java javac mvn gradle git docker kubectl helm gh claude codex brew tsc terraform swift dotnet".split(" ");
const V_DASH_V = new Set("node nodejs bun npm pnpm yarn npx ruby perl php git docker make claude codex brew gcc g++ cc c++ clang clang++ tsc".split(" "));
const V_BIG = new Set("python python3 pip pip3 rustc cargo rustup deno".split(" "));
const V_JAVA = new Set("java javac cmake".split(" "));
const V_SUB = new Set("go cargo docker kubectl gh git helm terraform".split(" "));
const NO_SUBHELP = new Set("node nodejs bun bunx deno python python3 ruby perl php npx claude codex git make cc gcc g++ c++ clang clang++ java javac".split(" "));
const SUBW = new Set("install add remove update run test build start publish init create list ls view info config cache audit outdated pack login logout exec pull push ps images logs inspect get describe apply delete status log show diff commit checkout branch tag remote fetch merge rebase reset stash clone pr issue release workflow repo api auth check clippy fmt doc new bench clean metadata tree search help".split(" "));
soft("npm", (t) => /^(test|t|tst|run|run-script|rum|urn)$/.test(firstPos(t)), "npm test / run は script を実行する（利用者が確かめる）");
soft("bun", (t) => /^(test|run)$/.test(firstPos(t)), "bun test / run は script を実行する（利用者が確かめる）");
soft("make pytest", () => true, "make / pytest は任意の実行（利用者が確かめる）");
soft("cargo", (t) => /^(build|test|check)$/.test(firstPos(t)), "cargo build / test / check は build script を実行する（利用者が確かめる）");
soft("go", (t) => /^(build|test|vet)$/.test(firstPos(t)), "go build / test / vet は任意の実行（利用者が確かめる）");
d13(DEVTOOLS.join(" "), (args, { name }) => {
  if (args.length === 0 || dynOrGlob(args)) return null;
  const t = texts(args);
  const x = t[0];
  if (t.length === 1) {
    if (x === "--version" || x === "--help") return OKX;
    if (x === "-v" && V_DASH_V.has(name)) return OKX;
    if (x === "-V" && V_BIG.has(name)) return OKX;
    if (x === "-version" && V_JAVA.has(name)) return OKX;
    if (x === "version" && V_SUB.has(name)) return OKX;
    return null;
  }
  if (t.length === 2 && t[1] === "--help" && !NO_SUBHELP.has(name) && SUBW.has(x)) return OKX;
  return null;
});

// 4. git の表の足し
GIT_SHORT["count-objects"] = { s: "vH" };
GIT_SHORT["ls-tree"] = { s: "rdtlz" };
GIT_SHORT["cherry"] = { s: "v" };
GIT_SHORT["merge-base"] = { s: "a" };
for (const o of "show-current is-ancestor exit-code human-readable recursive refs octopus independent fork-point".split(" ")) OPTS.git.l.add(o);
OPTS.journalctl.l.add("verify");
OPTS.journalctl.s += "1";
OPTS.kubectl.l.add("client");
OPTS.id.s += "ugGnrz";
OPTS.rg.s += "c";

// 5. gh
function ghGraphql(args: Word[]): V | null {
  const p = parseOpts(args, "XHfFqtR", ["--method", "--header", "--raw-field", "--field", "--input", "--jq", "--template", "--cache", "--hostname", "--repo"]);
  if (p.pos.length !== 2) return null;
  let query: string | null = null;
  for (const o of p.opts) {
    if (/^(-f|-F|--raw-field|--field)$/.test(o.f)) {
      const v = o.v ?? "";
      const eq = v.indexOf("=");
      if (eq <= 0 || !/^[A-Za-z_]\w*$/.test(v.slice(0, eq))) return A("gh api graphql の field の形");
      if ((o.f === "-F" || o.f === "--field") && v.slice(eq + 1).startsWith("@")) return A("gh api graphql -F @file は file を読む");
      if (v.slice(0, eq) === "query") {
        if (query !== null) return A("gh api graphql の query が 2 つ");
        query = v.slice(eq + 1);
      }
      continue;
    }
    if (/^(-q|--jq|--paginate|--slurp)$/.test(o.f)) continue;
    return A(`gh api graphql ${o.f} は許す option の表に無い`);
  }
  if (query === null) return null;
  const q = query.trim();
  if (/\bmutation\b/i.test(q)) return D("gh api graphql の mutation は書き込む");
  if (!/^(query\b|\{)/.test(q)) return A("gh api graphql の query が query か { で始まらない");
  return OKX;
}
d13("gh", (args) => {
  if (anyDyn(args)) return null;
  const t = texts(args);
  const pos = t.filter((x) => !x.startsWith("-"));
  if (t.includes("--watch") || (pos[0] === "run" && pos[1] === "watch")) return A("gh の --watch は終わらない");
  if (pos[0] === "api" && pos[1] === "graphql") return ghGraphql(args);
  return null;
});

// 6. npm
const TOKEN_KEY = /token|auth|pass|secret|cert|key|otp|credential/i;
d13("npm", (args) => {
  if (anyDyn(args)) return null;
  const t = texts(args);
  const pos = t.filter((x) => !x.startsWith("-"));
  if (pos[0] === "config" || pos[0] === "c") {
    if (pos[1] === "get") return pos.length === 3 && !TOKEN_KEY.test(pos[2]) ? OKX : A("npm config get は token・認証の key を出し得る");
    if (pos[1] === "list" || pos[1] === "ls") return A("npm config list は token を含み得る");
    return null;
  }
  if (pos[0] === "dist-tag" || pos[0] === "dist-tags" || pos[0] === "owner" || pos[0] === "author") {
    if ((pos[1] === "ls" || pos[1] === "list") && pos.slice(2).every((x) => /^[@\w./-]+$/.test(x))) return OKX;
    return D(`npm ${pos[0]} の変更は registry を変える`);
  }
  return null;
});

// 7. 小さい物
d13("date", (args) => {
  const p = parseOpts(args, "dfrRsuI", ["--file", "--date", "--reference"]);
  if (p.pos.some((w) => w.dyn)) return A("date の引数が静的に決まらない");
  return p.pos.some((w) => !w.t.startsWith("+")) ? D("date <時刻> は時計を変える") : null;
});
d13("man", (args) => {
  if (args.length === 0 || dynOrGlob(args)) return null;
  const t = texts(args);
  const flags = t.filter((x) => x.startsWith("-"));
  const words = t.filter((x) => !x.startsWith("-"));
  return flags.length === 1 && /^(-k|-f|-w|--apropos|--whatis|--where)$/.test(flags[0]) && words.length > 0 && words.every((x) => /^[\w.+:*-]+$/.test(x)) ? OKX : null;
});
d13("apropos whatis", (args) => (args.length > 0 && !dynOrGlob(args) && args.every((w) => /^-[alwer]$/.test(w.t) || /^[\w.+:*-]+$/.test(w.t)) && args.some((w) => !w.t.startsWith("-")) ? OKX : A("apropos / whatis は語だけ通す")));
d13("cal", (args) => (!dynOrGlob(args) && args.every((w) => /^-[13ymjhAB]+$/.test(w.t) || /^[A-Za-z0-9]+$/.test(w.t)) ? OKX : A("cal の引数")));
function binRule(name: string, shortOk: string, valArg: string, longOk: string): Rule {
  const lo = new Set(longOk.split(" "));
  return (args) => {
    if (dynOrGlob(args.filter((w) => w.t.startsWith("-")))) return AD(name);
    let files = 0;
    for (let i = 0; i < args.length; i++) {
      const x = args[i].t;
      if (x.startsWith("--")) {
        if (!lo.has(x.split("=")[0].slice(2))) return A(`${name} ${x} は許す option の表に無い`);
        continue;
      }
      if (x.startsWith("-") && x.length > 1) {
        for (let k = 1; k < x.length; k++) {
          const ch = x[k];
          if (valArg.includes(ch)) {
            if (!x.slice(k + 1)) i++;
            break;
          }
          if (!shortOk.includes(ch)) return A(`${name} -${ch} は許す option の表に無い`);
        }
        continue;
      }
      files++;
    }
    return files > 0 ? OKX : A(`${name} の file が見えない`);
  };
}
RULES["nm"] = binRule("nm", "AaCDgnoPprSsUuxjml", "t", "defined-only undefined-only extern-only demangle dynamic numeric-sort no-sort print-size size-sort reverse-sort print-file-name line-numbers special-syms");
RULES["readelf"] = binRule("readelf", "aAcdeghHIlnrsStuVWzDCTw", "pxR", "all file-header program-headers segments section-headers sections section-groups section-details headers syms symbols dyn-syms notes relocs unwind dynamic version-info arch-specific use-dynamic histogram wide string-dump hex-dump relocated-dump demangle");
RULES["objdump"] = binRule("objdump", "dDhxtTsSfprRCaGeWlgH", "Mjbm", "disassemble disassemble-all section-headers headers full-contents syms dynamic-syms reloc dynamic-reloc demangle file-headers private-headers all-headers source wide");
RULES["otool"] = binRule("otool", "LlhtdDfavVXcj", "", "");
d13("ethtool", (args) => {
  if (dynOrGlob(args)) return AD("ethtool");
  const t = texts(args);
  if (t.some((x) => /^-[sKEfpGCALNWUrtX]$|^--(set|change|flash|reset|test|identify|config)/.test(x))) return D("ethtool の設定は NIC を変える");
  const flags = t.filter((x) => x.startsWith("-"));
  const names = t.filter((x) => !x.startsWith("-"));
  return flags.every((f) => /^-[iSgkaclTP]$/.test(f)) && flags.length <= 1 && names.length === 1 && /^[\w.:@-]+$/.test(names[0]) ? OKX : A("ethtool は <名前> と読む option だけ通す");
});
d13("nc ncat netcat", (args) => {
  if (dynOrGlob(args)) return AD("nc");
  let z = false;
  let w = 0;
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i].t;
    if (t.startsWith("-") && t.length > 1) {
      for (let k = 1; k < t.length; k++) {
        const ch = t[k];
        if (ch === "z") z = true;
        else if ("vnu46".includes(ch)) continue;
        else if (ch === "w") {
          const val = t.slice(k + 1) || args[++i]?.t || "";
          if (!/^\d{1,2}$/.test(val)) return A("nc -w の値");
          w = Number(val);
          break;
        } else if ("lcek".includes(ch)) return D(`nc -${ch} は待ち受け・実行をする`);
        else return A(`nc -${ch} は許す option の表に無い`);
      }
    } else pos.push(t);
  }
  if (!z || w < 1 || w > 10) return A("nc は -z と -w（1〜10 秒）が要る");
  if (pos.length < 2 || !/^[\w.:-]+$/.test(pos[0])) return A("nc の host と port が見えない");
  const ports = pos.slice(1);
  if (!ports.every((x) => /^\d{1,5}(-\d{1,5})?$/.test(x) && (!x.includes("-") || Number(x.split("-")[1]) - Number(x.split("-")[0]) <= 1024))) return A("nc の port の形");
  return OKX;
});
NET_CMDS.add("nc");
NET_CMDS.add("ncat");
NET_CMDS.add("netcat");
const ipPrev = RULES["ip"];
d13("ip", (args, ctx) => {
  const lead = args.findIndex((w) => !/^-(4|6|br|brief|j|json|p|pretty|s|stats|d|details|o|oneline|c|color|h|human|r|resolve)$/.test(w.t));
  if (lead <= 0) return null;
  const r = ipPrev(args.slice(lead), ctx);
  return r.d === "allow" ? OKX : r;
});

// ---------------------------------------------------------------- 入口

export function judgeBash(command: string, opts: PathPolicyOptions = {}): PolicyResult {
  const st: St = { depth: 0, cmds: [], remote: false, x: { cwd: null, unk: false, prevSecret: false, piped: false } };
  CTX = opts;
  try {
    if (typeof command !== "string" || command.trim() === "") return { decision: "ask", reason: "command が空です", commands: [] };
    const r = analyze(command, st);
    return { decision: r.v.d, reason: r.v.r, commands: st.cmds };
  } catch {
    return { decision: "ask", reason: "判定中に問題が起きました", commands: st.cmds };
  }
}
