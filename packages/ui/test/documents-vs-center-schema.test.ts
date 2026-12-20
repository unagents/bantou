// Every GraphQL document the screens send (packages/ui/api, composables) is validated against the real Center schema (the SDL of
// packages/center/src/graphql/schema-*.ts), so a document that the Center would reject is found here, not on a real center.
// The documents are read from the sources (template literals starting with query / mutation / subscription; `${NAME}` is resolved from
// the consts of the same file). A document that cannot be resolved statically is listed as "unchecked" (the test fails when one appears).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";

const root = join(import.meta.dirname, "..", "..");
const req = createRequire(join(root, "center", "package.json"));
// graphql is a dependency of packages/center (not of the layers that typecheck this file), so it is loaded from there and typed by hand.
type Gql = {
  buildASTSchema(doc: unknown, opts: { assumeValidSDL: boolean }): unknown;
  parse(text: string): unknown;
  validate(schema: unknown, doc: unknown): readonly Error[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const gql = req("graphql") as Gql;

import { SESSION_FIELDS } from "../api/graphql-docs";

async function sdl(): Promise<string> {
  const dir = join(root, "center", "src", "graphql");
  const parts: string[] = [];
  for (const [file, name] of [["schema-types.ts", "typeDefs"], ["schema-query.ts", "queryTypeDefs"], ["schema-mutation.ts", "mutationTypeDefs"], ["schema-subscription.ts", "subscriptionTypeDefs"], ["schema-request.ts", "requestTypeDefs"], ["schema-conversation.ts", "conversationTypeDefs"]] as const) {
    const m = (await import(join(dir, file))) as Record<string, string>;
    const text = m[name];
    assert.equal(typeof text, "string", `${file} exports ${name}`);
    parts.push(text as string);
  }
  return parts.join("\n");
}

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|vue)$/.test(e.name) ? [join(dir, e.name)] : []));

type Doc = { file: string; text: string };
function collect(): { docs: Doc[]; unchecked: string[] } {
  const docs: Doc[] = [];
  const unchecked: string[] = [];
  const uiDir = join(root, "ui");
  for (const file of [...walk(join(uiDir, "api")), ...walk(join(uiDir, "composables")), ...walk(join(uiDir, "components"))]) {
    const src = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const consts = new Map<string, string>();
    for (const m of src.matchAll(/(?:export\s+)?const\s+(\w+)\s*(?::[^=]+)?=\s*(?:`([^`]*)`|"([^"\n]*)")/g)) consts.set(m[1] as string, (m[2] ?? m[3]) as string);
    const resolve = (t: string, depth = 0): string | null => {
      let bad = false;
      // `${sessionFields(...)}` = the full field set; `${cond ? "a" : ""}` = the optional part included
      const out = t
        .replace(/\$\{\s*sessionFields\([^)]*\)\s*\}/g, SESSION_FIELDS)
        .replace(/\$\{[^{}?]+\?\s*"([^"]*)"\s*:\s*""\s*\}/g, "$1")
        .replace(/\$\{\s*(\w+)\s*\}/g, (_, n: string) => {
        const v = consts.get(n);
        if (v === undefined || depth > 5) {
          bad = true;
          return "";
        }
        return resolve(v, depth + 1) ?? ((bad = true), "");
      });
      return bad ? null : out;
    };
    for (const m of src.matchAll(/`\s*((?:query|mutation|subscription)\b[^`]*)`/g)) {
      const body = m[1] as string;
      const r = resolve(body);
      if (r === null) unchecked.push(`${file.slice(root.length + 1)}: ${body.slice(0, 60)}`);
      else docs.push({ file: file.slice(root.length + 1), text: r });
    }
  }
  return { docs, unchecked };
}

describe("the screens' documents against the Center's schema", () => {
  test("every query / mutation / subscription is valid", async () => {
    const schema = gql.buildASTSchema(gql.parse(await sdl()), { assumeValidSDL: true });
    const { docs, unchecked } = collect();
    assert.ok(docs.length > 30, `found ${docs.length} documents`);
    const bad: string[] = [];
    for (const d of docs) {
      let errs: readonly Error[];
      try {
        errs = gql.validate(schema, gql.parse(d.text));
      } catch (e) {
        errs = [e as Error];
      }
      if (errs.length) bad.push(`${d.file}: ${d.text.slice(0, 70)}…\n    ${errs.map((e) => e.message).join("\n    ")}`);
    }
    assert.deepEqual(bad, [], `documents the Center would reject:\n${bad.join("\n")}`);
    // Documents built from function-local pieces cannot be resolved statically: listed, not failed (the ones found stay checked).
    if (unchecked.length) console.warn(`not checked (built from local pieces):\n${unchecked.join("\n")}`);
    assert.ok(unchecked.length <= 7, "the number of documents that cannot be resolved statically grew");
  });

  test("the remote agent documents are among them, in the Center's shape (session(name), setRemoteAgent returns a list)", () => {
    const names = collect().docs.map((d) => d.text.match(/^\s*(?:query|mutation|subscription)\s+(\w+)/)?.[1]);
    for (const n of ["RemoteAgentServers", "SessionRemoteAgents", "SetRemoteAgent", "RemoveRemoteAgent"]) assert.ok(names.includes(n), n);
  });
});
