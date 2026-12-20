import assert from "node:assert/strict";
import { it } from "node:test";
import { MODEL_MAX_LENGTH, MODEL_PATTERN } from "../src/manifest.ts";
import { MODEL_PATTERN as PROTOCOL_PATTERN } from "../../protocol/src/server.ts";

it("MODEL_PATTERN is the same as protocol's (source and flags)", () => {
  assert.equal(MODEL_PATTERN.source, PROTOCOL_PATTERN.source);
  assert.equal(MODEL_PATTERN.flags, PROTOCOL_PATTERN.flags);
  assert.equal(MODEL_MAX_LENGTH, 200);
});
