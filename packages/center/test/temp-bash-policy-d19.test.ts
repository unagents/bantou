import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeBash } from "../src/temp/bash-policy.js";

// D19: 本物の shell で素通りした 9 種類。文字列の判定だけ。command は実行しない。
const OPTS = { stateDir: "/var/lib/bantou-state", cwd: "/work/proj" };
const d = (c: string) => judgeBash(c, OPTS).decision;
const notAllow = (cs: string[]) => {
  for (const c of cs) assert.notEqual(d(c), "allow", c);
};
const allow = (cs: string[]) => {
  for (const c of cs) assert.equal(d(c), "allow", c);
};

test("D19-1: ]] の後に語が続く形は ask", () => {
  notAllow(["if [[ a ]] touch MARK; then ls; fi", "while [[ a ]] touch MARK; do ls; done", "until [[ a ]] touch MARK; do ls; done", "if false; then ls; elif [[ a ]] touch MARK; then ls; fi", "[[ a ]] touch MARK", "[ a ] touch MARK", "if [ a ] touch MARK; then ls; fi", "(( 1 )) touch MARK"]);
});

test("D19-2: $= $^ $~ $+ ${=o} は ask", () => {
  notAllow(["o=-oMARK; sort b.txt $=o", "o='-exec touch MARK ;'; find . $=o", "git diff $=o", "printf $=x", "ls $^o", "ls $~o", "ls $+o", "ls ${=o}", "ls ${~o}", "echo $=o"]);
});

test("D19-3: 引数を shell・正規表現に渡す command は固定の英数字だけ", () => {
  notAllow(["whereis 'a;touch MARK'", "which 'a;b'", "type 'a;b'", "apropos 'a;b'", "whatis 'a b;c'", "man 'a;b'", "whereis $x", "which *", "less file", "more file", "info ls"]);
  allow(["whereis ls", "which node", "type ls", "man ls", "which -a python3"]);
});

test("D19-4: 後ろの引数が出力先になる command", () => {
  notAllow(["uniq *.txt", "uniq $f", "uniq a b", "find . -exec uniq {} +", "xxd *.bin", "xxd a b", "base64 -o out in", "base64 --output=out in", "find . -exec xxd {} +"]);
  allow(["uniq a.txt", "uniq -c a.txt", "xxd a.bin", "base64 a.txt"]);
});

test("D19-5: sed の a\\ i\\ c\\ の後の行を読む", () => {
  notAllow(["sed 'a\\\ntext\nw MARK' f", "sed 'i\\\ntext\nw MARK' f", "sed 'c\\\ntext\ne' f", "sed 'a\\\ntext\nr /etc/passwd' f", "sed 'a text\nw MARK' f", "sed 'a\\\nx\\\ny\nw MARK' f"]);
  allow(["sed 'a\\\ntext' f", "sed 'a hello\np' f"]);
});

test("D19-6: printf の数の書式", () => {
  notAllow(["while read x; do printf '%d\\n' \"$x\"; done < f", "printf '%d' $x", "printf '%s' a; printf $f x", "printf '%*s' $n a", "printf '%x\\n' \"$y\"", "printf '%f' \"$z\""]);
  allow(["printf '%s\\n' \"$x\"", "printf '%b %q %c %%' a b c", "printf '%d\\n' 3", "printf '%5.2f' 1.5"]);
});

test("D19-7: exit return shift break continue と -t", () => {
  notAllow(['exit "$x"', 'return "$x"', 'shift "$x"', 'break "$x"', 'continue "$x"', '[ -t "$x" ]', "[[ -t ]]", "exit $x"]);
  allow(["exit 1", 'exit "$?"', "shift 2", "[ -t 1 ]", "exit"]);
});

test("D19-8: 意味の在る名前への代入", () => {
  notAllow(["RANDOM=$x", "SECONDS=a[$(touch MARK)]", 'COLUMNS="$x" ls', "LINES=$x", "HISTSIZE=x", "SHLVL=$y", "TMOUT=a", "OPTIND=a", "PATH=x", "IFS=x", "ENV=x", "BASH_ENV=x", "ZDOTDIR=x", "fpath=x", "path=x", "cdpath=x", "PS4='$(x)'", "PROMPT=x", "NULLCMD=x", "READNULLCMD=x", "WORDCHARS=x", "aliases=x", "functions=x", "commands=x", "FPATH=x"]);
  allow(["RANDOM=5", "COLUMNS=100 ls", "x=1", "name=abc", "o=-oMARK"]);
});

test("D19-9: export の glob・展開", () => {
  notAllow(["export a*", "export $x", "export a?=1", "export {a,b}", "export ~x"]);
  allow(["export FOO=bar"]);
});

test("D19 緩め: hash・test・jq", () => {
  allow(["md5 file", "md5sum file", "shasum -a 256 file", "sha256sum -c sums.txt", "cksum file", "shasum -c sums.txt", '[ "$n" -gt 100 ]', 'test "$n" -gt 100', "for f in a b; do jq -r .version \"$f\"; done"]);
  notAllow(["[[ \"$n\" -gt 100 ]]", 'jq -f "$f" x', 'jq "$p" f', "jq . $f"]);
});

test("D19 使いやすさ: 普通の状況確認は allow", () => {
  allow(["ls -la", "git status", "git log --oneline -5", "df -h", "ps aux | grep node", "cat package.json | jq .name", "echo hi && pwd", "for f in a b; do echo $f; done", "if [ -f a ]; then ls; fi", "if [[ -f a ]]; then ls; fi", "uname -a", "wc -l a.txt"]);
});
