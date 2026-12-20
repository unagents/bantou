import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_PATTERN as RUNTIME_PATTERN, MODEL_MAX_LENGTH as RUNTIME_MAX } from "@agent-hand/bantou-agent-bridge/runtime";
import { MODEL_PATTERN as PROTOCOL_PATTERN } from "@agent-hand/bantou-protocol";
import { MODEL_MAX_LENGTH, MODEL_PATTERN } from "../src/sessions.js";

test("MODEL_PATTERN・MODEL_MAX_LENGTH は agent-bridge の runtime の 1 つ（center は再 export）で、protocol の MODEL_PATTERN と同じ", () => {
  assert.equal(MODEL_PATTERN, RUNTIME_PATTERN);
  assert.equal(MODEL_MAX_LENGTH, RUNTIME_MAX);
  assert.equal(RUNTIME_PATTERN.source, PROTOCOL_PATTERN.source);
  assert.equal(RUNTIME_PATTERN.flags, PROTOCOL_PATTERN.flags);
  for (const v of ["claude-opus-4", "a.b_c[1m]", "-x", "a b", "", "a/b"]) assert.equal(RUNTIME_PATTERN.test(v), PROTOCOL_PATTERN.test(v), v);
});
