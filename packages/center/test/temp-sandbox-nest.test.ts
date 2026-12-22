import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTempLaunchOf, tempSettingsOf } from "../src/temp/temp-launch.js";

const gate = { url: "http://127.0.0.1:1/g" };
const user = { sandbox: { enabled: true, x: 1 } };

test("壁で包む時だけ、claude 自身の sandbox を切る", () => {
  assert.deepEqual(tempSettingsOf(user, gate, "s", true).sandbox, { enabled: false });
  assert.deepEqual(tempSettingsOf({}, gate, "s", true).sandbox, { enabled: false });
});

test("壁で包まない OS では、利用者の設定のまま", () => {
  assert.deepEqual(tempSettingsOf(user, gate, "s").sandbox, { enabled: true, x: 1 });
  assert.equal("sandbox" in tempSettingsOf({}, gate, "s", false), false);
});

test("buildTempLaunchOf: wrapped が settings に届く（settings が null の時も）", () => {
  const mk = (settings: Record<string, unknown> | null, wrapped?: boolean) => {
    const l = buildTempLaunchOf({ session: "s", main: { command: "claude", options: { kind: "claude", permissionMode: "default", mcpConfig: null, settings }, env: {} as NodeJS.ProcessEnv, cwd: "/w" }, subToken: "t", gate, ...(wrapped === undefined ? {} : { wrapped }) });
    return l.options.settings!;
  };
  assert.deepEqual(mk(user, true).sandbox, { enabled: false });
  assert.deepEqual(mk(null, true).sandbox, { enabled: false });
  assert.deepEqual(mk(user).sandbox, { enabled: true, x: 1 });
});
