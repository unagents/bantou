import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { parseDocument } from "yaml";
import { decodeSchemaBytes, importSchemaFile, isSchemaFileName, unregisteredTemplates } from "../composables/guardrailSchemaImport";
import { readSchemaSteps } from "../composables/guardrailSchemaSteps";
import { guardrailUpdate, type GuardrailRow } from "../composables/guardrailSchemas";

const specDriven = readFileSync(new URL("./fixtures/openspec-spec-driven/schema.yaml", import.meta.url), "utf8");
const specName = String(parseDocument(specDriven).get("name"));
const enc = (t: string) => new TextEncoder().encode(t);
const withBom = (t: string) => new Uint8Array([0xef, 0xbb, 0xbf, ...enc(t)]);

const ok = (file: string, bytes: Uint8Array, names: string[] = []): GuardrailRow => {
  const r = importSchemaFile(file, bytes, names);
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.row;
};
const err = (file: string, bytes: Uint8Array, names: string[] = []): string => {
  const r = importSchemaFile(file, bytes, names);
  assert.ok(!r.ok, "must be refused");
  assert.match(r.error, /^追加しなかった: /);
  return r.error;
};

describe("importSchemaFile: accepted files", () => {
  for (const file of ["schema.yaml", "schema.yml", "SCHEMA.YML", "anything-else.Yaml"]) {
    test(`the spec-driven fixture as ${file}: the YAML's name, the text as it is, no templates, not saved`, () => {
      const row = ok(file, enc(specDriven));
      assert.deepEqual(row, { name: specName, schema: specDriven, templates: [], saved: false });
      const read = readSchemaSteps(row.schema);
      assert.ok(read.ok);
      assert.ok(read.steps.length > 0);
      assert.ok(read.apply);
    });
  }
  test("the name is the YAML's name, not the file name", () => {
    assert.equal(ok("other-name.yml", enc("name: from-yaml\n")).name, "from-yaml");
  });
  test("a BOM, CRLF, comments, key order and unknown keys are kept byte for byte", () => {
    const text = "# top\r\nzzz: 1 # tail\r\nname: keep.me_1 # n\r\nunknown:\r\n  deep: [1, 2]\r\nartifacts: []\r\n";
    const row = ok("schema.yml", withBom(text));
    assert.equal(row.schema, `\uFEFF${text}`);
    assert.equal(row.name, "keep.me_1");
    assert.deepEqual([...enc(row.schema)], [...withBom(text)]);
    assert.ok(readSchemaSteps(row.schema).ok);
  });
  test("one document that starts with --- is one document", () => {
    const text = "---\nname: a\n";
    assert.equal(ok("a.yaml", enc(text)).schema, text);
  });
  test("anchors and aliases are fine: the text is kept, and the steps view is not offered for it", () => {
    const text = "name: anch\nbase: &b\n  id: a\n  generates: a.md\nartifacts:\n  - *b\napply:\n  requires: [a]\n";
    const row = ok("schema.yaml", enc(text));
    assert.equal(row.schema, text);
    assert.equal(readSchemaSteps(row.schema).ok, false);
  });
  test("what the schema means is not judged (no artifacts, unknown values)", () => {
    assert.equal(ok("s.yml", enc("name: bare\nartifacts: 3\napply: nope\n")).name, "bare");
  });
  test("other names in the draft do not matter; the update sends only the new name", () => {
    const base: GuardrailRow[] = [{ name: "flow", schema: "name: flow\n", templates: [{ path: "p.md", body: "P" }], saved: true }];
    const row = ok("schema.yaml", enc(specDriven), base.map((r) => r.name));
    assert.deepEqual(guardrailUpdate([...base, row], base), { [specName]: { schema: specDriven, templates: {} } });
  });
});

describe("importSchemaFile: refused files (nothing is added, the reason in Japanese)", () => {
  test("an extension that is not .yml / .yaml", () => {
    for (const f of ["schema.txt", "schema", "schema.yaml.bak", "yaml"]) assert.match(err(f, enc("name: a\n")), /拡張子/, f);
  });
  test("empty: no bytes, only a BOM, only blanks", () => {
    for (const b of [new Uint8Array(), withBom(""), enc(" \n\t\n")]) assert.match(err("schema.yml", b), /ファイルが空/);
  });
  test("only comments (no document) is empty too", () => {
    for (const t of ["# only a comment\n", "# a\n\n# b\n"]) assert.match(err("schema.yml", enc(t)), /ファイルが空/, t);
  });
  test("bytes that are not UTF-8", () => {
    assert.match(err("schema.yml", new Uint8Array([0x6e, 0x61, 0x6d, 0x65, 0x3a, 0x20, 0xff, 0xfe])), /UTF-8 として読めない/);
    assert.equal(decodeSchemaBytes(new Uint8Array([0xc3, 0x28])), null);
  });
  test("broken YAML", () => {
    assert.match(err("schema.yml", enc("name: a\nartifacts: [\n  - id: a\n")), /YAML が読めない/);
  });
  test("more than one document", () => {
    assert.match(err("schema.yml", enc("name: a\n---\nname: b\n")), /YAML 文書が複数ある/);
  });
  test("a repeated key, at the top or below", () => {
    assert.match(err("schema.yml", enc("name: a\nname: b\n")), /キーが重なっている/);
    assert.match(err("schema.yml", enc("name: a\napply:\n  tracks: x\n  tracks: y\n")), /キーが重なっている/);
  });
  test("the top is not a mapping", () => {
    for (const t of ["- name: a\n", "just text\n", "3\n", "null\n"]) assert.match(err("schema.yml", enc(t)), /一番上が key: value の形でない/, t);
  });
  test("no name", () => {
    assert.match(err("schema.yml", enc("version: 1\n")), /name が無い/);
  });
  test("a name that is not a string", () => {
    for (const t of ["name: 123\n", "name:\n", "name: true\n", "name: [a]\n", "name: {a: 1}\n", "x: &n a\nname: *n\n"]) assert.match(err("schema.yml", enc(t)), /name が文字列でない/, t);
  });
  test("a name outside the rule", () => {
    for (const n of ['""', "a/b", "a b", ".a", "_a", "-a", "日本語"]) assert.match(err("schema.yml", enc(`name: ${n}\n`)), /英数字で始まり/, n);
  });
  test("the same name as a row of the draft (saved or not): refused, never renamed", () => {
    assert.match(err("schema.yml", enc("name: flow\n"), ["other", "flow"]), /重なっている: flow/);
    assert.equal(ok("schema.yml", enc("name: Flow\n"), ["flow"]).name, "Flow");
  });
});

describe("unregisteredTemplates", () => {
  const text = "name: a\nartifacts:\n  - id: p\n    template: p.md\n  - id: d\n    template: sub/d.md\n  - id: q\n    template: p.md\n  - id: none\n";
  test("the templates the steps name and the row does not have, once each, in order", () => {
    assert.deepEqual(unregisteredTemplates(text, []), ["p.md", "sub/d.md"]);
    assert.deepEqual(unregisteredTemplates(text, [{ path: "p.md", body: "" }]), ["sub/d.md"]);
    assert.deepEqual(unregisteredTemplates(text, [{ path: "p.md", body: "" }, { path: "sub/d.md", body: "x" }]), []);
  });
  test("the fixture names templates", () => {
    assert.ok(unregisteredTemplates(specDriven, []).length > 0);
  });
  test("no template keys, a text that cannot be read, artifacts that is not a list: none", () => {
    for (const t of ["name: a\n", "", "artifacts: [\n", "artifacts: 3\n", "artifacts:\n  - 1\n  - template: 2\n"]) assert.deepEqual(unregisteredTemplates(t, []), [], t);
  });
});

describe("isSchemaFileName", () => {
  test(".yml and .yaml in any case", () => {
    for (const f of ["schema.yml", "schema.yaml", "a.b.YAML", "x.Yml"]) assert.equal(isSchemaFileName(f), true, f);
    for (const f of ["", "yml", "a.yamll", "a.json"]) assert.equal(isSchemaFileName(f), false, f);
  });
});
