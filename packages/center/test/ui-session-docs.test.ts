import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, validate } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import { mCreateSession, mUpdateSession, mWakeSession, Q_AGENTS, qSessions } from "../../ui/api/graphql-docs.js";

// desktop（ui）の問い合わせが、center の本物の schema で通る事（新しい center に古い desktop がつないだ時を含む）
test("ui の各項目の組の問い合わせは、center の schema の検証を通る（0.1.80 / 0.1.81 の desktop の組も）。agents の問い合わせも", () => {
  const schema = buildSchema();
  const sets = [
    { inputLocked: true, agent: true },
    { inputLocked: true, agent: false }, // 0.1.81 の desktop と同じ問い方
    { inputLocked: false, agent: false }, // 0.1.80 と同じ
  ];
  for (const f of sets) {
    for (const doc of [qSessions(f), mCreateSession(f), mUpdateSession(f), mWakeSession(f)]) {
      assert.deepEqual(validate(schema, parse(doc)).map((e) => e.message), [], doc.slice(0, 40));
    }
  }
  assert.deepEqual(validate(schema, parse(Q_AGENTS)).map((e) => e.message), []);
});
