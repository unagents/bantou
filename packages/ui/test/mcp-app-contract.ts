// The contract of the MCP Apps host, read from what the parent fixed (not edited here): the SDL of chapter 5 of
// docs/design/mcp-apps-host.md and the answers of packages/center/test/fixtures/mcp-apps/contract.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dirname, "..", "..", "..");

/** The ```graphql block of the design (enums, types, `extend type Query / Mutation`). */
export function mcpAppContractSdl(): string {
  const text = readFileSync(join(repo, "docs", "design", "mcp-apps-host.md"), "utf8");
  const m = text.match(/```graphql\n([\s\S]*?)```/);
  assert.ok(m, "the design has a graphql block");
  return m[1] as string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const mcpAppContractFixture = (): any => JSON.parse(readFileSync(join(repo, "packages", "center", "test", "fixtures", "mcp-apps", "contract.json"), "utf8"));
