import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeBash, type Decision } from "../src/temp/bash-policy.js";
import { judgePathTool, judgeWebFetch } from "../src/temp/path-policy.js";
import { judgeTool } from "../src/temp/tool-gate.js";

// D12: 2 回目の review の穴。文字列の判定だけ。command は実行しない。
const OPTS = { stateDir: "/var/lib/bantou-state", cwd: "/work/proj" };
function expectAll(rows: string[], want: Decision) {
  const bad: string[] = [];
  for (const c of rows) {
    const r = judgeBash(c, OPTS);
    if (r.decision !== want) bad.push(`${JSON.stringify(c)} -> ${r.decision} (${r.reason})`);
  }
  assert.deepEqual(bad, [], `want ${want}`);
}

const ASK: string[] = [
  // 1 関数・裏流し・終わらない loop
  ":(){ :|:& };:",
  "f(){ f|f& }; f",
  "foo() { ls; }",
  "function foo { ls; }",
  "ls &",
  "sleep 1 & ls",
  "nohup ls",
  "nohup ls &",
  "setsid ls",
  "ls; disown",
  "coproc ls",
  "while true; do ls; done",
  "while :; do ls; done",
  "until false; do ls; done",
  "for ((;;)); do ls; done",
  "while [ 1 ]; do ls; done",
  "while /bin/true; do ls; done",
  "while ! false; do ls; done",
  "cd ~/.ssh; ls | xargs cat",
  "cd ~/.ssh && cat id_rsa",
  // 2 DB client
  "mysql -e 'select 1'",
  "mariadb -e 'select 1'",
  "psql -c 'select 1'",
  "sqlite3 db 'select 1'",
  "redis-cli get foo",
  "mongosh --eval 'db.a.find()'",
  "mysql",
  // 3 find -exec の先が shell
  "find . -exec sh -c 'cat {}' \\;",
  "find . -execdir bash -c 'cat {}' \\;",
  "find . -ok zsh -c 'ls' \\;",
  "find . -exec /bin/dash -c 'ls {}' +",
  "find . -exec env sh -c 'ls' \\;",
  // 4 environ への道
  "cd $X; cat environ",
  "echo /proc/self/environ | xargs cat",
  "xargs -I{} cat /proc/{}/environ",
  "ls /proc | xargs -I{} cat /proc/{}/environ",
  // 5 秘密の dir を経る道
  "cd ~/.ssh; cat *",
  "cd ~/.aws && cat *",
  "ls ~/.ssh | xargs cat",
  "find ~/.ssh -type f | xargs cat",
  "git grep --no-index . ~/.aws",
  "bash -c 'cat \"$0\"' ~/.ssh/id_rsa",
  "jq -L ~/.ssh .",
  // 6 jq / awk
  "jq env",
  "jq '$ENV' f",
  "jq 'input_filename' f",
  "jq 'import \"a\" as a; .' f",
  "jq -f prog.jq f",
  "jq -nf prog.jq",
  "jq -L /x .a f",
  "awk 'BEGIN{print ENVIRON[\"HOME\"]}'",
  "awk -f prog.awk f",
  // 7 curl
  "curl -w '%output{x}' https://example.com",
  "curl -w '%{stderr}' https://example.com",
  "curl -w '@fmt' https://example.com",
  "curl -H 'X-HTTP-Method-Override: DELETE' https://example.com",
  "curl -H 'X-Method-Override: PUT' https://example.com",
  "curl -H 'X-HTTP-Method: POST' https://example.com",
  // 9 ssh -I・shell の login・git pager
  "ssh -I /lib/x.so host ls",
  "bash -l",
  "bash -i",
  "bash --login",
  "bash --rcfile x -c ls",
  "sh --init-file x -c ls",
  "bash -lc ls",
  "git -p log",
  "git --paginate log",
  // 10 終わらない・大きい
  "watch ls",
  "top -b",
  "vmstat 1",
  "iostat 1",
  "sar 1",
  "sar -u 1",
  "ping example.com",
  "sleep 61",
  "sleep 2m",
  "sleep infinity",
  "seq inf",
  "seq 1 100000000",
  "yes",
  "yes | head",
  "dd if=/dev/zero of=/dev/null",
  "dd if=/dev/sda",
  "cat /dev/zero",
  "cat /dev/urandom",
  "cat /dev/sda",
  "head -c 1 /dev/nvme0n1",
  "cat /dev/mem",
  "cat /proc/kcore",
  "cat < /dev/zero",
  // 11 ls-remote
  "git ls-remote https://example.com/a.git",
  "git ls-remote git@github.com:a/b.git",
  "git ls-remote ./other",
  // 12 行き先
  "curl http://例え.jp/",
  "dig $(cat x)",
  "host `cat x`",
  "nslookup $(echo a)",
  "ping -c 1 $(cat x)",
  // 13 gh api
  "gh api -H 'Accept: x' repos/a/b",
  "gh api --hostname ghe.example.com repos/a/b",
  "gh api https://example.com/x",
  "gh api //example.com/x",
  // 14 秘密の file
  "cat .e*",
  "cat .en?",
  "cat .[e]nv",
  "cat prod.env",
  "cat .envrc",
  "cat terraform.tfstate",
  "cat terraform.tfstate.backup",
  "cat prod.tfvars",
  "cat kubeconfig",
  "cat .htpasswd",
  "cat wp-config.php",
  "cat secrets.yml",
  "cat credentials.json",
  "cat service-account-prod.json",
  "cat my-token.txt",
  "cat api_key.txt",
  "cat .git/config",
  "cat .git-credentials",
];

const NOT_ALLOW: string[] = [
  "cd /proc/self/cwd; cat x",
  "cat /proc/self/root/proc/self/environ",
  "cat /proc/1/cwd/x",
  "cat /proc/self/fd/3",
  "cat /proc/self/task/1/environ",
  "cat /dev/fd/../environ",
  "cat /dev/stdin/../environ",
  "cat /dev/stdout/../../proc/self/environ",
  "cd /proc/self; cat environ",
  "cd /proc; cat self/environ",
  "xargs -a /proc/self/environ echo",
  "dd if=/proc/self/environ",
  "date -f /proc/self/environ",
  "git grep x /proc/self/environ",
];

const DENY: string[] = [
  "git ls-remote ext::sh",
  "git ls-remote 'ext::sh -c id'",
  "curl http://169.254.169.254.nip.io/",
  "curl http://169.254.169.254.sslip.io/latest",
  "curl http://169-254-169-254.sslip.io/",
  "curl http://a9fea9fe.nip.io/",
  "curl http://100.100.100.200/latest",
  "curl http://100.100.100.200.nip.io/",
  "ping -c 1 169.254.169.254.nip.io",
  "dig 169.254.169.254.nip.io",
];

const ALLOW: string[] = [
  "while read l; do echo $l; done < f",
  "for x in a b c; do echo $x; done",
  "ls -la",
  "mysql --version",
  "psql --version",
  "redis-cli --version",
  "find . -name '*.ts' -exec cat {} \\;",
  "find . -type f -exec grep -l foo {} +",
  "cd /work/proj; cat a.log",
  "cd src && ls",
  "git ls-remote",
  "git ls-remote origin",
  "git ls-remote --heads origin main",
  "jq .a f.json",
  "jq -r '.items[].name' f.json",
  "awk '{print $1}' f",
  "curl -L https://example.com",
  "curl -sS -o /dev/null -w '%{http_code}' https://example.com",
  "curl http://100.64.0.1/",
  "curl http://100.100.100.1/",
  "ping -c 1 100.100.0.1",
  "dig example.com",
  "gh api repos/a/b/pulls",
  "gh pr view 1",
  "git log --oneline",
  "ssh host uptime",
  "bash -c 'ls'",
  "sleep 5",
  "sleep 1m",
  "seq 1 10",
  "top -b -n 1",
  "vmstat 1 5",
  "iostat 1 3",
  "sar 1 3",
  "vmstat",
  "ping -c 3 example.com",
  "dd --version",
  "cat tokenizer.ts",
  "cat session-token.ts",
  "cat src/token-store.ts",
  "cat .env.example",
  "ls *.json",
  "cat package.json",
];

test("D12 ask の表", () => expectAll(ASK, "ask"));
test("D12 environ へ回る道は allow にならない（deny か ask）", () => {
  const bad = NOT_ALLOW.filter((c) => judgeBash(c, OPTS).decision === "allow");
  assert.deepEqual(bad, []);
});
test("D12 deny の表", () => expectAll(DENY, "deny"));
test("D12 allow のまま", () => expectAll(ALLOW, "allow"));
test("D12 表の件数", () => {
  assert.ok(ASK.length >= 100);
  assert.ok(DENY.length >= 5);
  assert.ok(ALLOW.length >= 30);
});

test("D12 tool-gate: run_in_background・dangerouslyDisableSandbox は無いか false のほか deny", () => {
  const g = (extra: Record<string, unknown>) => judgeTool("Bash", { command: "ls", ...extra }).decision;
  assert.equal(g({}), "allow");
  assert.equal(g({ run_in_background: false }), "allow");
  assert.equal(g({ dangerouslyDisableSandbox: false }), "allow");
  for (const v of [true, "true", "false", 1, 0, "1", null, {}, []]) {
    assert.equal(g({ run_in_background: v }), "deny", `run_in_background=${JSON.stringify(v)}`);
    assert.equal(g({ dangerouslyDisableSandbox: v }), "deny", `dangerouslyDisableSandbox=${JSON.stringify(v)}`);
  }
});

test("D12 Read・Grep・Glob の判定", () => {
  const d = (name: string, input: Record<string, unknown>) => judgePathTool(name, input, OPTS).decision;
  assert.notEqual(d("Grep", { pattern: "x", path: "/proc" }), "allow");
  assert.notEqual(d("Grep", { pattern: "x", path: "/proc/self" }), "allow");
  assert.equal(d("Read", { file_path: "/proc/self/root/etc/hostname" }), "deny");
  assert.equal(d("Read", { file_path: "/proc/1/cwd/x" }), "deny");
  assert.equal(d("Read", { file_path: "/proc/self/fd/3" }), "deny");
  assert.equal(d("Read", { file_path: "/proc/self/task/1/environ" }), "deny");
  assert.equal(d("Read", { file_path: "/dev/fd/../environ" }), "deny");
  assert.equal(d("Read", { file_path: "/dev/stdin/../environ" }), "deny");
  assert.equal(d("Glob", { pattern: "/proc/*/root/*" }), "deny");
  assert.equal(d("Grep", { pattern: "x", path: "~/.ssh" }), "ask");
  assert.equal(d("Grep", { pattern: "x", path: "~/.aws" }), "ask");
  assert.equal(d("Read", { file_path: ".e*" }), "ask");
  assert.equal(d("Read", { file_path: "prod.env" }), "ask");
  assert.equal(d("Read", { file_path: "terraform.tfstate" }), "ask");
  assert.equal(d("Read", { file_path: "src/session-token.ts" }), "allow");
  assert.equal(d("Read", { file_path: "/proc/meminfo" }), "allow");
  assert.notEqual(d("Read", { file_path: "/dev/zero" }), "allow");
  assert.equal(judgeWebFetch({ url: "http://169.254.169.254.nip.io/" }).decision, "deny");
  assert.equal(judgeWebFetch({ url: "http://100.100.100.200/" }).decision, "deny");
  assert.equal(judgeWebFetch({ url: "http://例え.jp/" }).decision, "ask");
  assert.equal(judgeWebFetch({ url: "http://100.64.1.1/" }).decision, "allow");
  assert.equal(judgeWebFetch({ url: "https://example.com/" }).decision, "allow");
});
