import { test } from "node:test";
import assert from "node:assert/strict";
import { jaiStudioProjectPresent } from "../../../src/plugins/jai/plugin.ts";

const mkfs = (files: Record<string, string>) => ({ exists: async (p: string) => p in files, readFile: async (p: string) => files[p] ?? "" });
const env = { HOME: "/h" };
const TUI = "/h/.config/jai-tui/config.json";
const STUDIO = "/h/.config/jai-studio/config.json";

test("Studio の project: tui の project が studio の profiles に在る時だけ true（値は読まず名前だけ）", async () => {
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":"p1"}', [STUDIO]: '{"profiles":{"p1":{"key":"k"}}}' })), true);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":"p1"}', [STUDIO]: '{"profiles":[{"name":"p1"}]}' })), true);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":"p2"}', [STUDIO]: '{"profiles":{"p1":{}}}' })), false);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: "{}" })), false);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({})), false);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":"p1"}' })), false);
  assert.equal(await jaiStudioProjectPresent({ ...env, XDG_CONFIG_HOME: "/x" }, mkfs({ "/x/jai-tui/config.json": '{"project":"p1"}', "/x/jai-studio/config.json": '{"profiles":{"p1":1}}' })), true);
});
test("形が崩れていれば null（auth_missing と決めつけない）", async () => {
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: "not json" })), null);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":5}' })), null);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":"p1"}', [STUDIO]: "[" })), null);
  assert.equal(await jaiStudioProjectPresent(env, mkfs({ [TUI]: '{"project":"p1"}', [STUDIO]: '{"profiles":3}' })), null);
});
