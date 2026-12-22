import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { startHttpServer } from "../src/http.js";
import { centerSettingsPatchSchema, mergeSettings } from "../src/project-settings.js";
import { SCHEMA_MCP_PATH, schemaSourceFromFile } from "../src/schema-server.js";

// #108: 画面が file から足した schema（file の文字列そのまま・templates なし・新しい名前だけ）を共通設定の更新として保存した後、
// 既存の schema server が今までと同じ方法（resources/list・resources/read）で出す事。center の API・保存の形は変えていない。

const ACCEPT = "application/json, text/event-stream";
const FIXTURE = fileURLToPath(new URL("../../ui/test/fixtures/openspec-spec-driven/schema.yaml", import.meta.url));

async function rpc(url: string, method: string, params?: unknown) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  const text = await r.text();
  return text ? (JSON.parse(text) as Record<string, any>) : undefined;
}

test("file から足した schema（#108）: 画面が送る更新（新しい名前だけ）を保存すると、schema server が既存の定義と並べて、読んだ文字列のまま出す", async () => {
  const fixture = await readFile(FIXTURE, "utf8");
  const crlf = "\uFEFF# comment\r\nname: crlf.flow_1\r\nx-unknown: [1, 2]   # kept\r\nartifacts: []\r\n";
  const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "schema-import-"));
  const file = join(dir, "center-settings.json");
  const h = await startHttpServer({ createServer: () => new McpServer({ name: "x", version: "0" }), schemas: schemaSourceFromFile(file), port: 0, bind: "127.0.0.1", token: "test-token-0123456789", log: () => {} });
  const url = `http://127.0.0.1:${h.port}${SCHEMA_MCP_PATH}`;
  const list = async () => ((await rpc(url, "resources/list"))!.result.resources as { name: string }[]).map((r) => r.name).sort();
  const read = async (n: string) => JSON.parse((await rpc(url, "resources/read", { uri: `schema:///schemas/${n}` }))!.result.contents[0].text) as { schema: string; templates: Record<string, string> };
  try {
    const before = { instructions: "keep me", openspecUrl: "https://openspec.example.test/mcp", guardrailSchemas: { flow: { schema: "name: flow\n", templates: { "proposal.md": "# P" } } } };
    await writeFile(file, JSON.stringify(before));
    assert.deepEqual(await list(), ["flow"]);

    // 画面の保存が送る形: guardrailSchemas に新しい名前だけ（guardrailUpdate の差分）
    const patch = centerSettingsPatchSchema.parse({ guardrailSchemas: { "spec-driven": { schema: fixture, templates: {} }, "crlf.flow_1": { schema: crlf, templates: {} } } });
    const after = mergeSettings(before as Parameters<typeof mergeSettings>[0], patch as Parameters<typeof mergeSettings>[1]) as Record<string, unknown>;
    assert.equal(after.instructions, "keep me");
    assert.equal(after.openspecUrl, "https://openspec.example.test/mcp");
    await writeFile(file, JSON.stringify(after));

    assert.deepEqual(await list(), ["crlf.flow_1", "flow", "spec-driven"]);
    const got = await read("spec-driven");
    assert.equal(got.schema, fixture, "file の文字列のまま");
    assert.deepEqual(got.templates, {});
    assert.equal((await read("crlf.flow_1")).schema, crlf, "BOM・CRLF・コメント・知らない key もそのまま");
    // 既存の定義は変わらない
    const flow = await read("flow");
    assert.equal(flow.schema, "name: flow\n");
    assert.deepEqual(flow.templates, { "proposal.md": "# P" });
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});
