import { createError, defineEventHandler, getHeader, getRequestHost, type EventHandler } from "h3";
import { loadGuardConfig, type GuardConfig } from "./config";
import { GuardError } from "./errors";
import { getWebConfig, mcpAppSandboxConfig } from "../config/web-config";
import { JwksCache } from "./jwks";
import { verifyAccessJwt, type AccessIdentity } from "./jwt";
import { checkOrigin } from "./origin";
import { checkProxyKey, PROXY_KEY_HEADER } from "./proxy-key";

export interface Guard {
  readonly config: GuardConfig;
  readonly jwks: JwksCache;
  /** Web の公開の origin（config の mcpAppSandbox.parentOrigin）。在れば、変更系はこの Origin だけを通す。 */
  readonly parentOrigin?: string;
}

declare module "h3" {
  interface H3EventContext {
    access?: AccessIdentity;
  }
}

/**
 * 全 route に掛ける守り。順序は L4 (共有鍵) → L3 (JWT) → Origin。
 * 設定が不正なら 500 で全拒否する（検証を切って続行しない）。
 */
export function createGuardHandler(getGuard: () => Guard): EventHandler {
  return defineEventHandler(async (event) => {
    try {
      const { config, jwks, parentOrigin } = getGuard();
      checkProxyKey(getHeader(event, PROXY_KEY_HEADER), config.proxyKey);
      event.context.access = await verifyAccessJwt(getHeader(event, "cf-access-jwt-assertion"), config, jwks);
      checkOrigin(event.method, getHeader(event, "origin"), getRequestHost(event), parentOrigin);
    } catch (e) {
      if (e instanceof GuardError) throw createError({ statusCode: e.status, statusMessage: e.code });
      throw createError({ statusCode: 500, statusMessage: "guard_error" });
    }
  });
}

let cached: Guard | undefined;

/** config の file（BANTOU_WEB_CONFIG）が在ればその guard の値、無ければ env から 1 度だけ組む。不正・欠けは毎回 GuardError(500) */
export function guardFromEnv(env: NodeJS.ProcessEnv = process.env): Guard {
  if (cached) return cached;
  let source: NodeJS.ProcessEnv;
  let parentOrigin: string | undefined;
  try {
    const file = getWebConfig(env);
    source = file ? { ...file.guardEnv } : env;
    parentOrigin = mcpAppSandboxConfig(env)?.parentOrigin;
  } catch {
    throw new GuardError(500, "guard_misconfigured");
  }
  const config = loadGuardConfig(source);
  cached = { config, jwks: new JwksCache({ url: config.certsUrl }), ...(parentOrigin !== undefined ? { parentOrigin } : {}) };
  return cached;
}

/** GET /api/me の本体。守り（plugins/00.guard.ts）が積んだ識別を返す */
export const meHandler: EventHandler = defineEventHandler((event) => {
  const access = event.context.access;
  if (!access) throw createError({ statusCode: 401, statusMessage: "jwt_missing" });
  return { email: access.email };
});
