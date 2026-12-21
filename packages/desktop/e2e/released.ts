import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

// AP14-31: the desktop mock answers like a center of the released version (tag v0.1.121). The check runs here, in Node, over the web
// package's fixture SDL (not copied); the browser-side mock asks for it through `window.__bantouReleasedValidate`. `graphql` is read
// from the web package, so desktop gets no new dependency.
const web = resolve(dirname(fileURLToPath(import.meta.url)), "../../web");
const gql = createRequire(resolve(web, "package.json"))("graphql") as typeof import("graphql");
const schema = gql.buildSchema(readFileSync(resolve(web, "test/released-center/fixtures/center-v0.1.121.graphql"), "utf8"));

/** The most one refused document may be sent in one test. */
export const MAX_REFUSALS_PER_DOCUMENT = 10;

export type Refused = Map<string, number>;

export function validateReleased(query: string): string[] {
  try {
    return gql.validate(schema, gql.parse(query)).map((e) => e.message);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
}

/** Switch the page's mock to the strict mode; every refusal is counted by the document (whitespace squeezed). */
export async function useReleasedCenter(page: Page): Promise<Refused> {
  const refused: Refused = new Map();
  await page.exposeFunction("__bantouReleasedValidate", (query: string) => {
    const errs = validateReleased(query);
    if (errs.length) { const k = query.replace(/\s+/g, " ").trim(); refused.set(k, (refused.get(k) ?? 0) + 1); }
    return errs;
  });
  return refused;
}
