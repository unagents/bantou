import { createSchema } from "graphql-yoga";
import type { GraphQLSchema } from "graphql";
import { resolvers } from "./resolvers/index.js";
import { requestResolvers } from "./resolvers/request.js";
import { mutationTypeDefs } from "./schema-mutation.js";
import { queryTypeDefs } from "./schema-query.js";
import { requestTypeDefs } from "./schema-request.js";
import { typeDefs } from "./schema-types.js";
import { subscriptionTypeDefs } from "./schema-subscription.js";
import { conversationTypeDefs } from "./schema-conversation.js";
import { kurocoAuthTypeDefs } from "./schema-kuroco-auth.js";
import { kurocoAuthResolvers } from "./resolvers/kuroco-auth.js";
import { kurocoAgentsTypeDefs } from "./schema-kuroco-agents.js";
import { kurocoAgentsResolvers } from "./resolvers/kuroco-agents.js";
import { mcpAppsTypeDefs } from "./schema-mcp-apps.js";
import { mcpAppsResolvers } from "./resolvers/mcp-apps.js";

/** center の GraphQL schema（SDL は schema-*.ts、resolver は resolvers/*.ts）。 */
export function buildSchema(): GraphQLSchema {
  return createSchema({
    typeDefs: [typeDefs, queryTypeDefs, mutationTypeDefs, subscriptionTypeDefs, requestTypeDefs, conversationTypeDefs, kurocoAuthTypeDefs, kurocoAgentsTypeDefs, mcpAppsTypeDefs],
    // resolver が schema に無い field を指していたら起動時に落とす（resolver の取りこぼしを test 以前に検出する）
    resolverValidationOptions: { requireResolversToMatchSchema: "error" },
    resolvers: [resolvers, requestResolvers, kurocoAuthResolvers, kurocoAgentsResolvers, mcpAppsResolvers] as never,
  });
}
