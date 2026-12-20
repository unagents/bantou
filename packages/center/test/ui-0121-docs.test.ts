import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse, validate } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";

// 公開版の画面（tag v0.1.121 = commit 3e58eeed）の問い合わせが、今の center の schema の検証を通る事。
// fixture（fixtures/ui-0.1.121-docs.json）は、その版の packages/ui の document を固めた物（出どころは file の source）。
// 合わない document は「旧い画面が新しい center で壊れる」事なので、落ちた時は直さずに一覧を報告する。
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ui-0.1.121-docs.json"), "utf8")) as { docs: { name: string; doc: string }[] };

test("v0.1.121 の画面の document は、今の center の schema の検証を通る", () => {
  assert.ok(fixture.docs.length > 50, "fixture が空に近い");
  const schema = buildSchema();
  const bad = fixture.docs.flatMap(({ name, doc }) => {
    const errors = validate(schema, parse(doc)).map((e) => e.message);
    return errors.length > 0 ? [`${name}: ${errors.join(" / ")}`] : [];
  });
  assert.deepEqual(bad, []);
});
