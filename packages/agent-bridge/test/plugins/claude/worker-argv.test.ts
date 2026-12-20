import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { buildClaudeArgs } from "../../../src/plugins/claude/index.ts";
import { cases } from "./argv-cases.ts";

const golden = JSON.parse(readFileSync(new URL("./golden/argv.json", import.meta.url), "utf8")) as Record<string, string[]>;

for (const [name, o] of cases()) {
  it(`argv golden: ${name}`, () => {
    assert.deepEqual(buildClaudeArgs(o as never), golden[name]);
  });
}
