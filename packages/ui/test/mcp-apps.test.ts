// The MCP Apps host documents and the list's distinctions, against the contract the parent fixed (the design's SDL and contract.json).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";

import * as docs from "../api/mcp-app-docs";
import { MCP_APP_STATUS_TEXT, mcpAppDirectEntry, mcpAppListKind, mcpAppStatusText, mcpAppToolKind, mcpAppViewMayCall } from "../api/mcp-app-util";
import type { McpAppStatus, McpAppTool } from "../api/mcp-app-util";
import { mcpAppContractFixture, mcpAppContractSdl } from "./mcp-app-contract";

const req = createRequire(join(import.meta.dirname, "..", "..", "center", "package.json"));
type Gql = {
  buildASTSchema(doc: unknown, opts: { assumeValidSDL: boolean }): unknown;
  parse(text: string): unknown;
  validate(schema: unknown, doc: unknown): readonly Error[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const gql = req("graphql") as Gql;
const fx = mcpAppContractFixture();

describe("MCP Apps host: documents", () => {
  const schema = gql.buildASTSchema(gql.parse(`scalar JSON\ntype Query { _: Boolean }\ntype Mutation { _: Boolean }\n${mcpAppContractSdl()}`), { assumeValidSDL: true });

  test("the six documents are valid on the design's schema", () => {
    const all = Object.entries(docs);
    assert.deepEqual(all.map(([k]) => k).sort(), ["M_MCP_APP_AUTH_PAGE", "M_MCP_APP_CALL_TOOL", "M_MCP_APP_CANCEL", "M_MCP_APP_CLOSE", "M_MCP_APP_OPEN", "M_MCP_APP_OPEN_SETTINGS", "M_MCP_APP_READ_RESOURCE", "Q_MCP_APP_TOOLS"]);
    for (const [name, d] of all) if (name !== "M_MCP_APP_OPEN_SETTINGS" && name !== "M_MCP_APP_AUTH_PAGE") assert.deepEqual(gql.validate(schema, gql.parse(d)).map((e) => e.message), [], name);
  });

  test("#290: the open of the web differs only by settingsOnly, which a center without the argument refuses", () => {
    assert.equal(docs.M_MCP_APP_OPEN_SETTINGS.replace(", settingsOnly: true", ""), docs.M_MCP_APP_OPEN);
    const errors = gql.validate(schema, gql.parse(docs.M_MCP_APP_OPEN_SETTINGS)).map((e) => e.message);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /Unknown argument "settingsOnly"/);
  });

  test("each document asks for every field the fixture answers with", () => {
    const has = (doc: string, v: Record<string, unknown>, what: string) => {
      for (const k of Object.keys(v)) assert.match(doc, new RegExp(`\\b${k}\\b`), `${what}: ${k}`);
    };
    has(docs.Q_MCP_APP_TOOLS, fx.tools.ok, "tools");
    has(docs.Q_MCP_APP_TOOLS, fx.tools.ok.tools[0], "tools.tools[0]");
    has(docs.M_MCP_APP_OPEN, fx.open.ok, "open");
    has(docs.M_MCP_APP_OPEN, fx.open.ok.tool, "open.tool");
    has(docs.M_MCP_APP_OPEN, fx.open.ok.resource, "open.resource");
    has(docs.M_MCP_APP_CALL_TOOL, fx.call.userShowCounter.response, "call");
    has(docs.M_MCP_APP_CALL_TOOL, fx.call.userShowCounter.request, "call variables");
    has(docs.M_MCP_APP_READ_RESOURCE, fx.read.ok.response, "read");
    has(docs.M_MCP_APP_READ_RESOURCE, fx.read.ok.request, "read variables");
  });
});

describe("MCP Apps host: what the list shows", () => {
  test("each answer of the list query in the fixture is told apart (design 7)", () => {
    const kinds = Object.fromEntries(Object.entries(fx.tools as Record<string, { status: McpAppStatus }>).map(([k, v]) => [k, mcpAppListKind(v.status)]));
    assert.deepEqual(kinds, {
      ok: "ok", plainServer: "ok", unsupportedTransport: "unsupported-transport", unreachable: "unreachable", timeout: "unreachable", auth: "auth", protocol: "protocol",
    });
    assert.equal(mcpAppListKind("NOT_FOUND"), "unreachable");
    assert.equal(mcpAppListKind("CONFIG_ERROR"), "auth");
    assert.equal(mcpAppListKind("CLOSED"), "other");
  });

  test("the fixture's tools: with a UI, without one, not allowed; a tool without a UI stays in the list", () => {
    const tools = fx.tools.ok.tools as McpAppTool[];
    assert.equal(tools.length, 7);
    // #261 E2: the Center's fixture values of the direct entry point reach the UI's type as they are
    assert.ok([...tools, ...(fx.tools.plainServer.tools as McpAppTool[]), fx.open.ok.tool as McpAppTool].every((t) => typeof t.globalEntrypoint === "boolean"));
    assert.deepEqual(tools.filter((t) => t.globalEntrypoint).map((t) => [t.name, t.uiResourceUri, t.allowed]), [["show_counter", "ui://fixture-apps/counter.html", true]]);
    assert.equal((fx.open.ok.tool as McpAppTool).globalEntrypoint, true);
    assert.deepEqual((fx.tools.plainServer.tools as McpAppTool[]).map((t) => t.globalEntrypoint), [false]);
    const kinds = Object.fromEntries(tools.map((t) => [t.name, mcpAppToolKind(t)]));
    assert.equal(kinds.show_counter, "ui");
    assert.equal(kinds.increment, "plain");
    assert.equal(kinds.model_only, "plain");
    assert.equal(kinds.plain_echo, "plain");
    assert.equal(kinds.denied_ui, "denied");
    assert.deepEqual((fx.tools.plainServer.tools as McpAppTool[]).map(mcpAppToolKind), ["plain"]);
  });

  test("the View may call a tool only when its visibility has app and it is allowed (the fixture's FORBIDDEN cases)", () => {
    const by = Object.fromEntries((fx.tools.ok.tools as McpAppTool[]).map((t) => [t.name, t]));
    assert.equal(mcpAppViewMayCall(by.increment as McpAppTool), true);
    assert.equal(mcpAppViewMayCall(by.model_only as McpAppTool), false);
    assert.equal(mcpAppViewMayCall(by.denied_ui as McpAppTool), false);
    assert.equal(fx.call.viewModelOnly.response.status, "FORBIDDEN");
    assert.equal(fx.call.denied.response.status, "FORBIDDEN");
  });

  test("the direct entry point of a connection: declared, with a UI and allowed; none is chosen among several (#261 E4)", () => {
    const tools = fx.tools.ok.tools as McpAppTool[];
    assert.equal(mcpAppDirectEntry(tools)?.name, "show_counter");
    assert.equal(mcpAppDirectEntry(fx.tools.plainServer.tools as McpAppTool[]), null);
    assert.equal(mcpAppDirectEntry([]), null);
    const entry = tools.find((t) => t.name === "show_counter") as McpAppTool;
    assert.equal(mcpAppDirectEntry([{ ...entry, allowed: false }]), null);
    assert.equal(mcpAppDirectEntry([{ ...entry, uiResourceUri: null }]), null);
    assert.equal(mcpAppDirectEntry([{ ...entry, globalEntrypoint: false }]), null);
    // More than one declared entry point: which one to open is not decided (the Issue), so none is chosen.
    assert.equal(mcpAppDirectEntry([entry, { ...entry, name: "other_entry" }]), null);
  });

  test("every status of the fixture and of the design's enum has a text", () => {
    const inFixture = new Set<string>();
    for (const v of Object.values(fx.tools) as { status: string }[]) inFixture.add(v.status);
    for (const v of Object.values(fx.open) as { status: string }[]) inFixture.add(v.status);
    for (const v of [...Object.values(fx.call), ...Object.values(fx.read)] as { response: { status: string } }[]) inFixture.add(v.response.status);
    for (const s of inFixture) assert.ok(s in MCP_APP_STATUS_TEXT, s);
    const enumBody = mcpAppContractSdl().match(/enum McpAppStatus \{([\s\S]*?)\}/)?.[1] ?? "";
    const inDesign = enumBody.replace(/#.*$/gm, "").split(/\s+/).filter(Boolean);
    assert.deepEqual([...inDesign].sort(), Object.keys(MCP_APP_STATUS_TEXT).sort());
    assert.match(mcpAppStatusText("SOMETHING_NEW"), /SOMETHING_NEW/);
  });
});
