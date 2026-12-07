/**
 * schema の MCP server（schema-discovery のプロトコルに則る、center に内蔵の口）。
 *
 * guardrail の設定（center-settings.json の guardrailSchemas）の schema 定義を、MCP の resource として返す。
 * - resource template `schema:///schemas/{name}`。名前の規則は GUARDRAIL_SCHEMA_NAME（`[A-Za-z0-9][A-Za-z0-9._-]*`、大文字小文字を区別する）。
 * - `resources/list` は全件を 1 回の応答で返す（cursor 無し）。capability は resources だけ。
 * - `resources/read` の contents はちょうど 1 件: uri は要求 URI と完全一致、mimeType は application/json、
 *   text は `{"name", "schema"（schema.yaml の文字列）, "templates"（templates/ からの相対 path → 中身）}` の JSON。
 * - 無い名前・template に合っても規則外の名前（正規化して別の schema を返さない）・他の URI は JSON-RPC error -32002（data.uri）。
 * - transport は Streamable HTTP の stateless・JSON 応答の POST だけ（session・SSE は無い。http.ts が 1 リクエストごとに server と transport を作る）。
 * bantou は YAML の中身を解釈しない。
 */
import { claudeAllowRule } from "./agents/claude/mcp.js";
import type { SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ErrorCode, ListResourcesRequestSchema, ListResourceTemplatesRequestSchema, McpError, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { readCached } from "./mcp-source.js";
import type { Interfaces } from "./center-endpoint.js";
import { workerHostOf } from "./worker-ws.js";
import { GUARDRAIL_SCHEMA_NAME, guardrailSchemasOf, type GuardrailSchema } from "./project-settings.js";

/** center の http server でこの口を出す path。 */
export const SCHEMA_MCP_PATH = "/mcp/schemas";
/** resource の URI の前置き。後ろに名前が付く。 */
export const SCHEMA_URI_PREFIX = "schema:///schemas/";
/** resource template（プロトコルの正本）。 */
export const SCHEMA_URI_TEMPLATE = `${SCHEMA_URI_PREFIX}{name}`;
export const SCHEMA_MIME_TYPE = "application/json";
/** プロトコルの「無い時」の JSON-RPC error の code（MCP の resource not found）。 */
export const RESOURCE_NOT_FOUND = -32002;

/** 今の schema 定義（名前 → 中身）を返す関数。呼ぶたびに今の値を返す（center の再起動なしで足した・消した定義が反映される）。読めなければ空。 */
export type SchemaSource = () => Record<string, GuardrailSchema>;

/**
 * 設定 file から SchemaSource を作る。呼ぶたびに file を見て、変わった時だけ読み直す（mcp-source.ts と同じ読み方。center の再起動は要らない）。
 * file が無ければ空。壊れて読めない時も空（log に理由の種類だけ）。
 */
export function schemaSourceFromFile(settingsPath: string, log: (m: string) => void = () => {}): SchemaSource {
  const read = readCached<Record<string, GuardrailSchema>>(
    settingsPath,
    (raw) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("not object");
      return guardrailSchemasOf(raw);
    },
    {},
    log,
  );
  return () => {
    const r = read();
    return r.ok ? r.value : {};
  };
}

/**
 * launch の `schema`（center の schema server /mcp/schemas の指し先。認証の header は付けない: protocol 2.2.0）を組み立てる。host は launch の `ws` と同じ 1 個（workerHostOf: publicHost が在ればそれ、無ければ候補の先頭）、port は http の port。
 * `center` の候補のようには試さない（設計 docs/design/protocol-center-endpoint.md の Q7。その 1 個に届かない所からは schema server に届かない）。
 * http で待ち受けていない（port が null）・host が決まらない時は undefined（launch に入れない）。
 */
export function launchSchemaOf(o: { bind: string; publicHost?: string; port: number | null; interfaces?: Interfaces }): SchemaDiscovery | undefined {
  if (o.port === null) return undefined;
  const host = workerHostOf({ bind: o.bind, ...(o.publicHost ? { publicHost: o.publicHost } : {}), ...(o.interfaces ? { interfaces: o.interfaces } : {}) });
  return host === undefined ? undefined : schemaDiscoveryOf(`http://${host}:${o.port}${SCHEMA_MCP_PATH}`);
}

/** 同じ中身の object（launch の `schema`）。`headers` は付けない（protocol 2.2.0。/mcp/schemas は Authorization を求めない）。 */
export function schemaDiscoveryOf(url: string): SchemaDiscovery {
  return { type: "http", url };
}

/**
 * openspec-mcp の接続 URL に、schema の取得元（center の /mcp/schemas の URL）を query `schemaSource` で付ける（openspec-mcp 10.0.0）。
 * openspecUrl に既に schemaSource が在っても center の値で置き換える。取得元が決まらない（undefined）時は openspecUrl のまま。
 */
export function withSchemaSource(openspecUrl: string, schemaUrl: string | undefined): string {
  if (schemaUrl === undefined) return openspecUrl;
  const u = new URL(openspecUrl);
  u.searchParams.set("schemaSource", schemaUrl);
  return u.toString();
}

/** session に自動で足す openspec-mcp の entry 名（tool は mcp__openspec__*）。 */
export const OPENSPEC_SERVER_KEY = "openspec";

/**
 * center 共通の設定 `openspecUrl` があれば、session の MCP 設定に `openspec`（type: http）を足し、allow に `mcp__openspec__*` を足す。
 * 接続 URL の query `schemaSource` に launch の `schema` と同じ url（center の /mcp/schemas）を付ける（withSchemaSource）。schema が決まらない（host 未決定）時は付けない。
 * 設定に同じ名前の接続があれば center のこの entry が勝つ。
 */
export function applyOpenspec(
  mcp: { servers: Record<string, unknown>; allow: string[] },
  o: { openspecUrl: string | undefined; schema: SchemaDiscovery | undefined },
): void {
  if (!o.openspecUrl) return;
  mcp.servers[OPENSPEC_SERVER_KEY] = { type: "http", url: withSchemaSource(o.openspecUrl, o.schema?.url) };
  const rule = claudeAllowRule(OPENSPEC_SERVER_KEY);
  if (!mcp.allow.includes(rule)) mcp.allow.push(rule);
}

/** URI から名前を取り出す。template に合い、名前が規則に合う時だけ。無ければ undefined（正規化・decode はしない）。 */
export function schemaNameOfUri(uri: string): string | undefined {
  if (!uri.startsWith(SCHEMA_URI_PREFIX)) return undefined;
  const name = uri.slice(SCHEMA_URI_PREFIX.length);
  return GUARDRAIL_SCHEMA_NAME.test(name) ? name : undefined;
}

const notFound = (uri: string): McpError => new McpError(RESOURCE_NOT_FOUND as ErrorCode, "Resource not found", { uri });

/** schema の MCP server を 1 つ作る（http.ts が 1 リクエストごとに呼ぶ）。 */
export function createSchemaServer(source: SchemaSource): Server {
  const server = new Server({ name: "bantou-schema", version: "1" }, { capabilities: { resources: {} } });
  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: Object.keys(source())
      .sort()
      .map((name) => ({ uri: `${SCHEMA_URI_PREFIX}${name}`, name, mimeType: SCHEMA_MIME_TYPE })),
  }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: [{ uriTemplate: SCHEMA_URI_TEMPLATE, name: "schema", mimeType: SCHEMA_MIME_TYPE }],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, (req) => {
    const uri = req.params.uri;
    const name = schemaNameOfUri(uri);
    const all = source();
    if (name === undefined || !Object.hasOwn(all, name)) throw notFound(uri);
    const def = all[name]!;
    return { contents: [{ uri, mimeType: SCHEMA_MIME_TYPE, text: JSON.stringify({ name, schema: def.schema, templates: def.templates }) }] };
  });
  return server;
}
