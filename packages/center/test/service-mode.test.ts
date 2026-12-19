import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../src/args.js";
import { PortInUseError } from "../src/port-check.js";
import { assertServiceInvocation, explicitPath, EXIT_CONFIG, EXIT_RESOURCE_BUSY, ServiceStartError, sessionPathFor, shouldWatchParent, startupFailureExitCode } from "../src/service-mode.js";

const valid = { uid: 501, euid: 501, home: "/Users/service-test", path: "/usr/bin:/bin" };

test("--service は値なしの明示オプション。従来の既定には追加しない", () => {
  assert.equal(parseArgs([]).service, undefined);
  assert.deepEqual(parseArgs(["--service", "--transport", "http", "--config", "/tmp/center.json"]), {
    config: "/tmp/center.json", transport: "http", bind: "127.0.0.1", service: true,
  });
  assert.equal(parseArgs(["--transport", "http", "--service"]).service, true);
  assert.throws(() => parseArgs(["--service", "true"]), /不明な引数/);
});

test("http sidecar だけ親を監視し、サービスと stdio は監視しない", () => {
  assert.equal(shouldWatchParent({ transport: "http" }), true);
  assert.equal(shouldWatchParent({ transport: "http", service: true }), false);
  assert.equal(shouldWatchParent({ transport: "stdio" }), false);
});

test("サービスは root・stdio・HOME/PATH 不備を状態に触れる前に拒否する", () => {
  const args = { transport: "http", service: true };
  assert.doesNotThrow(() => assertServiceInvocation(args, valid));
  assert.throws(() => assertServiceInvocation(args, { ...valid, uid: 0 }), ServiceStartError);
  assert.throws(() => assertServiceInvocation(args, { ...valid, euid: 0 }), ServiceStartError);
  assert.throws(() => assertServiceInvocation({ ...args, transport: "stdio" }, valid), /--transport http/);
  for (const home of [undefined, "", "relative/home"]) {
    assert.throws(() => assertServiceInvocation(args, { ...valid, home }), /HOME/);
  }
  for (const path of [undefined, "", ":", "/usr/bin:", ":/bin", "bin:/usr/bin", ".:/bin"]) {
    assert.equal(explicitPath(path), null);
    assert.throws(() => assertServiceInvocation(args, { ...valid, path }), /PATH/);
  }
  assert.equal(explicitPath(valid.path), valid.path);
  assert.doesNotThrow(() => assertServiceInvocation({ transport: "stdio" }, { uid: 0 }));
});

test("サービスは login shell を一度も呼ばず、指定 PATH をそのまま子へ渡す", async () => {
  const path = await sessionPathFor({ service: true }, {
    env: { PATH: valid.path }, resolve: async () => { throw new Error("login shell must not be called"); },
  });
  assert.equal(path, valid.path);
  await assert.rejects(sessionPathFor({ service: true }, {
    env: {}, resolve: async () => { throw new Error("login shell must not be called"); },
  }), ServiceStartError);
  let calls = 0;
  assert.equal(await sessionPathFor({}, {
    env: {}, resolve: async () => { calls++; return { path: "/legacy/bin" }; },
  }), "/legacy/bin");
  assert.equal(calls, 1);
});

test("サービスの恒久エラーと異常終了を区別し、既存 sidecar の終了コードは維持する", () => {
  const busy = new PortInUseError("port 7910 は使用中");
  assert.equal(startupFailureExitCode(busy, { service: true }), EXIT_RESOURCE_BUSY);
  assert.equal(startupFailureExitCode(busy, {}), 0);
  assert.equal(startupFailureExitCode(busy, { port: 7910 }), 1);
  assert.equal(startupFailureExitCode(new ServiceStartError("HOME"), { service: true }), EXIT_CONFIG);
  assert.equal(startupFailureExitCode(new Error("config が不正: port"), { service: true }), EXIT_CONFIG);
  assert.equal(startupFailureExitCode(new Error("config が不正: port"), {}), 1);
  assert.equal(startupFailureExitCode(new Error("unexpected failure"), { service: true }), 1);
});
