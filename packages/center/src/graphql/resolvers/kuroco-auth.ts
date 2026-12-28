import { GraphQLError } from "graphql";
import type { GraphqlContext } from "../context.js";

/**
 * Kuroco の agent ごとの認証の照会の resolver（schema-kuroco-auth.ts。#143）。照会だけで、状態を変えない。
 * 鍵の種類で分けない（agentPluginCatalog の読み取りと同じ）。
 */
type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

/** 登録名の長さの上限（Kuroco の登録名より十分に長い。長すぎる入力を service へ渡さない）。 */
const NAME_MAX = 200;

export const kurocoAuthResolvers: { Query: Record<string, Resolver>; KurocoAgentAuthMethodKind: Record<string, string> } = {
  // GraphQL の enum の名前と内部の値の写し（内部は plugin の宣言の綴り）
  KurocoAgentAuthMethodKind: { FORM: "form", OAUTH: "oauth", DEVICE_CODE: "deviceCode" },
  Query: {
    kurocoAgentAuth: (_p, args, { services }) => {
      const agentName = args.agentName;
      if (typeof agentName !== "string" || agentName.length === 0 || agentName.length > NAME_MAX) throw new GraphQLError("agentName は 1〜200 文字", { extensions: { code: "BAD_USER_INPUT" } });
      if (!services.kurocoAuth) throw new GraphQLError("Kuroco の認証の照会が使えない", { extensions: { code: "OPERATION_FAILED" } });
      return services.kurocoAuth(agentName);
    },
  },
};
