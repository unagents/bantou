import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeBash } from "../src/temp/bash-policy.js";

// D18: option の位置の展開（2）と zsh の構文（3）。文字列の判定だけ。command は実行しない。
const OPTS = { stateDir: "/var/lib/bantou-state", cwd: "/work/proj" };
const d = (c: string) => judgeBash(c, OPTS).decision;
const notAllow = (cs: string[]) => {
  for (const c of cs) assert.notEqual(d(c), "allow", c);
};

test("D18-2: printf の最初の引数が展開なら ask", () => {
  notAllow(["printf ${X:--v} a", "printf $X a", "printf $(echo -v) a", "printf {-v,x} a", "printf * a", 'printf "$X" a', "printf `echo -v` a"]);
});

test("D18-2: option の位置に展開が来て、危ない option の在る command は ask", () => {
  notAllow(["sort $F", "sort ${O:--o} x", "date $A", "sed $X f", "tail $X f", "find $X", "git $X", "curl $U", "sysctl $A", "hostname $N", "tee $A", "xargs $C"]);
});

test("D18-2: 危ない option の無い物・-- の後・printf の 2 つ目以降は allow のまま", () => {
  for (const c of ["grep $PAT file", "ls $DIR", "cat $F", "echo $X", "printf '%s\\n' $X", "printf -- '%s' $X", "wc -l $F", "head -n 3 $F", "du -sh $D", "grep x -- $F", "ls -la $D"]) assert.equal(d(c), "allow", c);
});

test("D18-3: glob の修飾・括弧つきの語は ask", () => {
  notAllow(["ls *(e:'touch x':)", "ls *(+f)", "ls *(.N)", "ls **/*(.)", "ls $x(.)", "cat =(ls)", "echo a(b)"]);
});

test("D18-3: = で始まる語・~ の zsh の形は ask", () => {
  notAllow(["ls =ls", "cat =cat", "echo =x", "echo ~[x]", "echo ~1", "echo ~=a"]);
  assert.equal(d("[ a = b ]"), "allow");
  assert.equal(d("echo a=b"), "allow");
});

test("D18-3: 括弧の flag・添字は ask", () => {
  notAllow(["echo ${(e)x}", "echo ${(P)x}", "echo ${(%)x}", "echo $x[1]", 'echo "$x[(e)y]"', "echo ${x}[1]", "echo $1[2]"]);
});

test("D18-3: print -P/-z・printf -v の添字・precommand・関数の定義は ask 以上", () => {
  notAllow(["print -P '%F'", "print -z ls", "printf -v 'a[$(touch x)]' hi", "noglob ls", "nocorrect ls", "command ls", "builtin ls", "exec ls", "- ls", "autoload -U f", "zmodload zsh/system", "zle -N f", "bindkey a b", "sched +1 ls", "add-zsh-hook precmd f", "precmd() { ls; }", "chpwd() { ls; }"]);
});

test("D18-3: repeat・foreach・select・always・短い for は ask 以上", () => {
  notAllow(["repeat 2 ls", "foreach x (a b); ls; end", "for x (a b) ls", "select x in a b; do ls; done", "{ ls } always { ls }", "ls }"]);
});

test("D18-3: 数の比較・裏流し・history・引用の違い・comment は ask", () => {
  notAllow(["(( 1 + 2 ))", "[[ $x -eq 1 ]]", "test $x -eq 1", "ls &|", "ls &!", "echo !!", "echo !$", "echo !ls", 'echo $"a"', "echo $'\\x41'", "echo $'\\u0041'", "ls # ; touch x", "ls # `touch x`", "ls # a|b"]);
});

test("D18-3: 両方の shell で同じに読める物は allow のまま", () => {
  for (const c of ["echo hi!", "echo 'a!b'", "echo \"a!b\"", "[ a != b ]", "echo $'a\\nb'", "ls | cat", "ls |& cat", "cat <(ls)", "echo a # ok", "echo a#b", "[[ 1 -eq 2 ]]", "echo $((1+2))", "ls -la", "git status && echo done"]) assert.equal(d(c), "allow", c);
});
