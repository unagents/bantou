import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { CONVERSATION_EVENT_KINDS } from "../src/events.ts";

// center の types.ts を「文字として」読んで kind の一覧が同じか見る（import はしない）。
it("event kinds match center's ConversationEvent vocabulary", () => {
  const f = join(import.meta.dirname, "..", "..", "center", "src", "conversation", "types.ts");
  if (!existsSync(f)) return;
  const m = /CONVERSATION_EVENT_KINDS = \[([\s\S]*?)\]/.exec(readFileSync(f, "utf8"));
  assert.ok(m);
  const kinds = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...CONVERSATION_EVENT_KINDS], kinds);
});
