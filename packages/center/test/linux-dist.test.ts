import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT_CONFIG, EXIT_RESOURCE_BUSY } from "../src/service-mode.js";

// Linux の配布の unit（packages/center/linux）。render は何も書かないので macOS でも Linux でも流せる。
const script = join(process.cwd(), "linux", "center-linux.sh");
const render = (...args: string[]) => spawnSync("bash", [script, "render", ...args], { encoding: "utf8" });
const OK = ["--user", "bantou-center", "--home", "/var/lib/bantou-center", "--path", "/usr/local/bin:/usr/bin:/bin"];

test("render: 既定の値で unit を出す（非 root・HOME と PATH の明示・サービスモード）", () => {
  const r = render(...OK);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const want of [
    "User=bantou-center",
    "Group=bantou-center",
    "WorkingDirectory=/var/lib/bantou-center",
    "Environment=HOME=/var/lib/bantou-center",
    "Environment=PATH=/usr/local/bin:/usr/bin:/bin",
    "ExecStart=/opt/bantou-center/current/bantou-center --service --transport http --bind 127.0.0.1 --config /var/lib/bantou-center/state/center.json",
    "Restart=on-failure",
    "SyslogIdentifier=bantou-center",
    "WantedBy=multi-user.target",
  ]) assert.ok(lines.includes(want), `${want} が無い\n${r.stdout}`);
  assert.doesNotMatch(lines.filter((l) => !l.startsWith("#")).join("\n"), /@[A-Z_]+@/);
});

test("render: 起こし直さない終了コードは center の恒久エラー（2・73・78）と一致する", () => {
  const r = render(...OK);
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split("\n").find((l) => l.startsWith("RestartPreventExitStatus="));
  assert.equal(line, `RestartPreventExitStatus=2 ${EXIT_RESOURCE_BUSY} ${EXIT_CONFIG}`);
});

test("render: 指定した prefix・bind・config・group・unit を使う", () => {
  const r = render("--user", "svc", "--group", "grp", "--home", "/srv/c", "--path", "/usr/bin", "--prefix", "/srv/opt", "--bind", "0.0.0.0", "--config", "/srv/c/s/center.json", "--unit", "center-b");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Group=grp$/m);
  assert.match(r.stdout, /^ExecStart=\/srv\/opt\/current\/bantou-center --service --transport http --bind 0\.0\.0\.0 --config \/srv\/c\/s\/center\.json$/m);
  assert.match(r.stdout, /^SyslogIdentifier=center-b$/m);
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
    ["--user", "u", "--home", "/h", "--path", "/usr/bin", "--config", "/h/a|b.json"],
    ["--user", "u", "--home", "/h"],
    ["--home", "/h", "--path", "/usr/bin"],
    ["--user", "u", "--home", "/h", "--path", "/usr/bin", "--nope", "x"],
  ];
  for (const args of bad) {
    const r = render(...args);
    assert.equal(r.status, 2, `${args.join(" ")}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "", args.join(" "));
  }
});

test("unit の雛形: 停止の上限は launchd の ExitTimeOut と同じ 20 秒、子は center の後に止める", () => {
  const unit = readFileSync(join(process.cwd(), "linux", "bantou-center.service.in"), "utf8");
  assert.match(unit, /^TimeoutStopSec=20$/m);
  assert.match(unit, /^KillMode=mixed$/m);
  assert.match(unit, /^KillSignal=SIGTERM$/m);
});
