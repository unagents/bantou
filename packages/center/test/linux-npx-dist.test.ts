import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { EXIT_CONFIG, EXIT_RESOURCE_BUSY } from "../src/service-mode.js";
import { linuxUpdateOptions } from "../src/update-linux.js";

// npx の入口の unit（packages/center/linux/center-npx.sh。#273）。render は何も書かないので macOS でも Linux でも流せる。
const script = join(process.cwd(), "linux", "center-npx.sh");
const render = (...args: string[]) => spawnSync("bash", [script, "render", ...args], { encoding: "utf8" });
const OK = ["--path", "/usr/local/bin:/usr/bin:/bin"];
const body = (text: string) => text.split("\n").filter((l) => !l.startsWith("#")).join("\n");
const CONFIG = "/opt/bantou/center/.local/state/bantou-center/center.json";

test("render: 既定の値で unit を出す（非 root・latest・npx が main pid）", () => {
  const r = render(...OK);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const want of [
    "User=bantou",
    "Group=bantou",
    "WorkingDirectory=/opt/bantou/center",
    "Environment=HOME=/opt/bantou/center",
    "Environment=PATH=/usr/local/bin:/usr/bin:/bin",
    "Environment=BANTOU_UPDATE_SCRIPT=disabled-by-npx-unit",
    "RuntimeDirectory=bantou-center-npx",
    // 版を 1 度だけ確定し、同じ起動の npx をその版に固定する。npx へ latest は渡さない
    `ExecStartPre=/bin/sh -c '/usr/bin/npm view bantou-center@latest version --cache="$$RUNTIME_DIRECTORY/npm-check" --fetch-retries=0 --fetch-timeout=20000 | grep -Ex "[0-9]+[.][0-9]+[.][0-9]+" > "$$RUNTIME_DIRECTORY/version"'`,
    // -c の exec が無いと sh が残り、SIGTERM が center へ届かない
    `ExecStart=/bin/sh -c 'read -r v < "$$RUNTIME_DIRECTORY/version" && echo "npm latest: $$v" && export BANTOU_CENTER_EXPECT_VERSION="$$v" && exec /usr/bin/npx -y --prefer-online --package="bantou-center@$$v" -c "exec bantou-center --service --transport http --bind 127.0.0.1 --config ${CONFIG}"'`,
    "Restart=on-failure",
    "KillSignal=SIGTERM",
    "KillMode=mixed",
    "UMask=0077",
    "WantedBy=multi-user.target",
  ]) assert.ok(lines.includes(want), `${want} が無い\n${r.stdout}`);
  assert.doesNotMatch(body(r.stdout), /@[A-Z_]+@/);
  // 既存の入口の物（supervisord・固定 path の binary・更新の復旧）を持ち込まない
  assert.doesNotMatch(body(r.stdout), /supervisord|\/opt\/bantou\/bin|recover-pre|recover-post|ExecStartPost|BANTOU_UPDATE_(BIN_DIR|HOME|CONF)|CLAUDE_CONFIG_DIR/);
});

test("render: 恒久エラーの終了コードは起こし直さない（center の番号と同じ）", () => {
  const r = render(...OK);
  const line = r.stdout.split("\n").find((l) => l.startsWith("RestartPreventExitStatus="));
  assert.equal(line, `RestartPreventExitStatus=2 ${EXIT_RESOURCE_BUSY} ${EXIT_CONFIG}`);
});

test("render: 固定版と各値の指定が ExecStart と unit に入る", () => {
  const r = render("--path", "/opt/node/bin:/usr/bin:/bin", "--version", "0.1.131", "--npx", "/opt/node/bin/npx", "--user", "svc", "--group", "svcg", "--home", "/srv/center", "--bind", "0.0.0.0", "--config", "/srv/center/c.json");
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const want of [
    "User=svc",
    "Group=svcg",
    "WorkingDirectory=/srv/center",
    'ExecStart=/opt/node/bin/npx -y --prefer-online --package=bantou-center@0.1.131 -c "exec bantou-center --service --transport http --bind 0.0.0.0 --config /srv/center/c.json"',
  ]) assert.ok(lines.includes(want), `${want} が無い\n${r.stdout}`);
  // 固定版は registry の版を問わない。ExecStart は 1 つだけ
  assert.equal(lines.filter((l) => l.startsWith("ExecStart=")).length, 1);
  assert.doesNotMatch(body(r.stdout), /ExecStartPre|RuntimeDirectory/);
});

test("render: 断る値は何も出さず終了 2", () => {
  const cases: string[][] = [
    [],
    ["--path", "/usr/bin:/bin", "--version", "^0.1.0"],
    ["--path", "/usr/bin:/bin", "--version", "next"],
    ["--path", "/usr/bin:/bin", "--version", "0.1"],
    ["--path", "/usr/bin:/bin", "--user", "root"],
    ["--path", "/usr/bin:/bin", "--npx", "/opt/node/bin/npx"],
    ["--path", "/usr/bin:/bin", "--npx", "npx"],
    ["--path", "usr/bin"],
    ["--path", "/usr/bin::/bin"],
    ["--path", "/usr/bin:/bin", "--home", "/opt/../etc"],
    ["--path", "/usr/bin:/bin", "--config", "/a/@HOME@/c.json"],
    ["--path", "/usr/bin:/bin", "--bind", "127.0.0.1 --port 1"],
    ["--path", "/usr/bin:/bin", "--bogus", "x"],
  ];
  for (const c of cases) {
    const r = render(...c);
    assert.equal(r.status, 2, `${JSON.stringify(c)}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "", JSON.stringify(c));
  }
});

test("unit が渡す BANTOU_UPDATE_SCRIPT で、入れ替えの script が在っても画面からの更新は無効になる", () => {
  const r = render(...OK);
  const line = r.stdout.split("\n").find((l) => l.startsWith("Environment=BANTOU_UPDATE_SCRIPT="));
  assert.ok(line);
  const value = line.slice("Environment=BANTOU_UPDATE_SCRIPT=".length);
  const logs: string[] = [];
  const got = linuxUpdateOptions({
    platform: "linux",
    env: { BANTOU_UPDATE_SCRIPT: value },
    centerStateDir: "/tmp/none",
    appVersion: "0.1.131",
    pubkey: undefined,
    arch: "x64",
    exists: () => true, // 既定の path に script が在る host でも
    log: (m) => logs.push(m),
  } as Parameters<typeof linuxUpdateOptions>[0]);
  assert.deepEqual(got, {});
  assert.equal(logs.length, 1);
});
