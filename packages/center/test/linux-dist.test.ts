import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT_CONFIG, EXIT_RESOURCE_BUSY } from "../src/service-mode.js";

// Linux の配布の unit と supervisord の config（packages/center/linux）。render は何も書かないので macOS でも Linux でも流せる。
const script = join(process.cwd(), "linux", "center-linux.sh");
const run = (cmd: string, ...args: string[]) => spawnSync("bash", [script, cmd, ...args], { encoding: "utf8" });
const render = (...args: string[]) => run("render", ...args);
const conf = (...args: string[]) => run("render-conf", ...args);
const OK = ["--path", "/usr/local/bin:/usr/bin:/bin"];
const body = (text: string, mark: string) => text.split("\n").filter((l) => !l.startsWith(mark)).join("\n");

test("render: 既定の値で unit を出す（非 root・HOME と PATH の明示・固定配置の supervisord）", () => {
  const r = render(...OK);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const want of [
    "User=bantou",
    "Group=bantou",
    "WorkingDirectory=/opt/bantou/center",
    "Environment=HOME=/opt/bantou/center",
    "Environment=PATH=/usr/local/bin:/usr/bin:/bin",
    "Environment=BANTOU_UPDATE_BIN_DIR=/opt/bantou/bin",
    "Environment=BANTOU_UPDATE_HOME=/opt/bantou/center",
    "Environment=BANTOU_UPDATE_CONF=/opt/bantou/center/supervisor/supervisord.conf",
    "ExecStartPre=/opt/bantou/bin/update-center-linux.sh recover-pre",
    "ExecStart=/opt/bantou/bin/supervisord -c /opt/bantou/center/supervisor/supervisord.conf",
    "ExecStartPost=/opt/bantou/bin/update-center-linux.sh recover-post",
    "Restart=on-failure",
    "UMask=0077",
    "SyslogIdentifier=bantou-center",
    "WantedBy=multi-user.target",
  ]) assert.ok(lines.includes(want), `${want} が無い\n${r.stdout}`);
  assert.doesNotMatch(body(r.stdout, "#"), /@[A-Z_]+@/);
  // 版ごとの dir・symlink に依らない。center の起動は supervisord の config の側
  // CLAUDE_CONFIG_DIR は雛形に足さない（今の Center の起動環境を保つ）。制御は unix socket だけ
  assert.doesNotMatch(body(r.stdout, "#"), /current|releases|bantou-center --service|CLAUDE_CONFIG_DIR|inet_http_server/);
});

test("render-conf: 既定の値で config を出す（unix socket だけ・固定配置の center）", () => {
  const r = conf(...OK);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const want of [
    "[unix_http_server]",
    "file=/opt/bantou/center/supervisor/supervisord.sock",
    "serverurl=unix:///opt/bantou/center/supervisor/supervisord.sock",
    "[program:center]",
    "command=/opt/bantou/bin/bantou-center --service --transport http --bind 127.0.0.1 --config /opt/bantou/center/.local/state/bantou-center/center.json",
    "directory=/opt/bantou/center",
    'environment=HOME="/opt/bantou/center",PATH="/usr/local/bin:/usr/bin:/bin"',
    "autorestart=unexpected",
    "startsecs=0",
    "stopsignal=TERM",
  ]) assert.ok(lines.includes(want), `${want} が無い\n${r.stdout}`);
  const text = body(r.stdout, ";");
  assert.doesNotMatch(text, /@[A-Z_]+@/);
  // pidfile は logfile=/dev/stdout では書かれないので置かない
  assert.doesNotMatch(text, /inet_http_server|current|releases|service supervise|pidfile|CLAUDE_CONFIG_DIR/);
});

test("render-conf: 起こし直さない終了コードは 0 と center の恒久エラー（2・73・78）と一致する", () => {
  const r = conf(...OK);
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split("\n").find((l) => l.startsWith("exitcodes="));
  assert.equal(line, `exitcodes=0,2,${EXIT_RESOURCE_BUSY},${EXIT_CONFIG}`);
});

test("render・render-conf: 指定した user・group・home・bin-dir・supervisor-dir・bind・config・unit を使う", () => {
  const opts = ["--home", "/srv/c", "--path", "/usr/bin", "--bin-dir", "/srv/bin", "--supervisor-dir", "/srv/sv", "--unit", "center-b"];
  const u = render("--user", "svc", "--group", "grp", ...opts);
  assert.equal(u.status, 0, u.stderr);
  assert.match(u.stdout, /^User=svc$/m);
  assert.match(u.stdout, /^Group=grp$/m);
  assert.match(u.stdout, /^ExecStart=\/srv\/bin\/supervisord -c \/srv\/sv\/supervisord\.conf$/m);
  assert.match(u.stdout, /^SyslogIdentifier=center-b$/m);
  const c = conf(...opts, "--bind", "0.0.0.0", "--config", "/srv/c/s/center.json");
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stdout, /^file=\/srv\/sv\/supervisord\.sock$/m);
  assert.match(c.stdout, /^command=\/srv\/bin\/bantou-center --service --transport http --bind 0\.0\.0\.0 --config \/srv\/c\/s\/center\.json$/m);
  assert.match(c.stdout, /^identifier=center-b$/m);
});

test("render: center が断る値・unit を壊す値は、置く前に断る（終了 2、何も出さない）", () => {
  const bad: string[][] = [
    ["--user", "root", "--home", "/h", "--path", "/usr/bin"],
    ["--user", "u", "--home", "rel/x", "--path", "/usr/bin"],
    ["--user", "u", "--home", "/h/../x", "--path", "/usr/bin"],
    ["--user", "u", "--home", "/h", "--path", "bin:/usr/bin"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin::/bin"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin:"],
    ["--user", "u", "--home", "/h %h", "--path", "/usr/bin"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin", "--bin-dir", "/b|c"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin", "--supervisor-dir", "sv"],
    ["--user", "u", "--home", "/h"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin", "--nope", "x"],
    // 欄の印（@）を含む値は、後の置換で別の欄に書き換わるので断る
    ["--user", "u", "--home", "/h/@PATH@", "--path", "/usr/bin"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin:/@UNIT@"],
  ];
  for (const args of bad) {
    const r = render(...args);
    assert.equal(r.status, 2, `${args.join(" ")}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "", args.join(" "));
  }
});

test("render-conf: config を壊す値は、置く前に断る（終了 2、何も出さない）", () => {
  const bad: string[][] = [
    ["--home", "/h"],
    ["--home", "/h", "--path", "/usr/bin", "--config", "/h/a|b.json"],
    ["--home", "/h", "--path", "/usr/bin", "--config", "rel.json"],
    ["--home", "/h", "--path", "/usr/bin", "--bind", "0.0.0.0 x"],
    ["--home", "/h", "--path", '/usr/bin"x'],
    ["--home", "/h", "--path", "/usr/bin", "--bind", "@CONFIG@"],
    ["--home", "/h/@CONFIG@", "--path", "/usr/bin"],
  ];
  for (const args of bad) {
    const r = conf(...args);
    assert.equal(r.status, 2, `${args.join(" ")}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "", args.join(" "));
  }
});

test("雛形: center の停止の上限は launchd の ExitTimeOut と同じ 20 秒、unit の上限はそれより長い", () => {
  const unit = readFileSync(join(process.cwd(), "linux", "bantou-center.service.in"), "utf8");
  const sv = readFileSync(join(process.cwd(), "linux", "supervisord.conf.in"), "utf8");
  assert.match(sv, /^stopwaitsecs=20$/m);
  assert.match(unit, /^TimeoutStopSec=30$/m);
  assert.match(unit, /^KillMode=mixed$/m);
  assert.match(unit, /^KillSignal=SIGTERM$/m);
});
