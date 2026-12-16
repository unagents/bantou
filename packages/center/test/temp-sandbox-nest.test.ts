import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTempLaunch, tempSettings } from "../src/temp/temp-launch.js";

const gate = { url: "http://127.0.0.1:1/g" };
const user = JSON.stringify({ sandbox: { enabled: true, x: 1 } });

test("壁で包む時だけ、claude 自身の sandbox を切る", () => {
  assert.deepEqual(JSON.parse(tempSettings(user, gate, "s", true) as string).sandbox, { enabled: false });
  assert.deepEqual(JSON.parse(tempSettings("{}", gate, "s", true) as string).sandbox, { enabled: false });
});

test("壁で包まない OS では、利用者の設定のまま", () => {
  assert.deepEqual(JSON.parse(tempSettings(user, gate, "s") as string).sandbox, { enabled: true, x: 1 });
  assert.equal("sandbox" in JSON.parse(tempSettings("{}", gate, "s", false) as string), false);
});

test("buildTempLaunch: wrapped が --settings に届く（--settings が無い時も）", () => {
  const mk = (args: string[], wrapped?: boolean) => {
    const l = buildTempLaunch({ session: "s", main: { command: "claude", args, env: {} as NodeJS.ProcessEnv, cwd: "/w" }, subToken: "t", gate, ...(wrapped === undefined ? {} : { wrapped }) });
    return JSON.parse(l.args[l.args.indexOf("--settings") + 1]);
  };
  assert.deepEqual(mk(["--settings", user], true).sandbox, { enabled: false });
  assert.deepEqual(mk([], true).sandbox, { enabled: false });
  assert.deepEqual(mk(["--settings", user]).sandbox, { enabled: true, x: 1 });
});
