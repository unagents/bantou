/**
 * MCP Apps の resolver（schema-mcp-apps.ts の field と 1 対 1。docs/design/mcp-apps-host.md 5 章）。
 * 認証は既存の設定の query / mutation と同じ（http.ts の認証だけ。鍵の種類で分けない）。
 * Web の利用者の識別（ctx.webSubject）が在る要求だけ、持ち主と範囲の制限が付く（docs/design/mcp-apps-web-settings.md 4 章）。
 * 中身は services.mcpApps（src/mcp-apps.ts）へそのまま渡す。接続の URL・header・鍵はここを通らない。
 */
import { GraphQLError } from "graphql";
import type { McpAppCaller } from "../../mcp-app-settings.js";
import { McpAppCapacityError, type McpApps } from "../../mcp-apps.js";
import { SESSION_NAME } from "../../sessions.js";
import type { GraphqlContext } from "../context.js";

type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;
type Target = Parameters<McpApps["tools"]>[0];
type Origin = Parameters<McpApps["callTool"]>[0]["origin"];

const badInput = (message: string): GraphQLError => new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });

function appsOf(ctx: GraphqlContext): McpApps {
  const a = ctx.services.mcpApps;
  if (!a) throw new GraphQLError("MCP Apps を扱えない center", { extensions: { code: "OPERATION_FAILED" } });
  return a;
}

/** header が在れば（値が不正でも）制限つきの呼び出し元。鍵の識別が無い時も null のまま渡して断らせる。 */
const callerOf = (ctx: GraphqlContext): McpAppCaller | undefined =>
  ctx.webSubject === undefined ? undefined : { key: ctx.client?.id ?? null, subject: ctx.webSubject };

function targetOf(v: unknown): Target {
  const t = (v ?? {}) as { session?: unknown; name?: unknown };
  if (typeof t.name !== "string" || t.name === "") throw badInput("target.name: 接続の名前が要る");
  if (t.session !== undefined && t.session !== null && (typeof t.session !== "string" || !SESSION_NAME.test(t.session))) throw badInput("target.session: 英数字と _ - のみ");
  return { name: t.name, ...(typeof t.session === "string" ? { session: t.session } : {}) } as Target;
}

const text = (v: unknown, field: string): string => {
  if (typeof v !== "string" || v === "") throw badInput(`${field}: 空にできない`);
  return v;
};

export const mcpAppsResolvers: { Query: Record<string, Resolver>; Mutation: Record<string, Resolver> } = {
  Query: {
    mcpAppTools: (_p, args, ctx) => appsOf(ctx).tools(targetOf(args.target)),
  },
  Mutation: {
    mcpAppOpen: (_p, args, ctx) => appsOf(ctx).open(targetOf(args.target), text(args.toolName, "toolName"), args.settingsOnly === true, callerOf(ctx)).catch((e: unknown) => {
        throw e instanceof McpAppCapacityError ? new GraphQLError(e.message, { extensions: { code: "OPERATION_FAILED" } }) : e;
      }),
    mcpAppCallTool: (_p, args, ctx) =>
      appsOf(ctx).callTool({
        appSessionId: text(args.appSessionId, "appSessionId"),
        callId: text(args.callId, "callId"),
        name: text(args.name, "name"),
        arguments: args.arguments,
        origin: args.origin as Origin,
      } as Parameters<McpApps["callTool"]>[0], callerOf(ctx)),
    mcpAppReadResource: (_p, args, ctx) => appsOf(ctx).readResource(text(args.appSessionId, "appSessionId"), text(args.uri, "uri"), callerOf(ctx)),
    mcpAppAuthPage: (_p, args, ctx) => appsOf(ctx).authPage(text(args.appSessionId, "appSessionId"), text(args.url, "url"), callerOf(ctx), ctx.webOrigin),
    mcpAppCancel: (_p, args, ctx) => appsOf(ctx).cancel(String(args.appSessionId), String(args.callId), callerOf(ctx)),
    mcpAppClose: (_p, args, ctx) => appsOf(ctx).close(String(args.appSessionId), callerOf(ctx)),
  },
};
