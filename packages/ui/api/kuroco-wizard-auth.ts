// Thin join (#254): the name picked in AddAgentWizard, the MCP App entry (#183), and the auth gate's showAuthApp.
// No GraphQL and no Center contract. The Host is injected; null means the App is not shown (unavailable, no row).
import { createMcpAppAuthEntry, type McpAppAdapter, type McpAppAuthSession } from "./mcp-app-settled";
import type { KurocoAuthAppOutcome, KurocoAuthView } from "./kuroco-auth-gate";

/** The open request handed to the screen, plus the name that screen picked. */
export interface KurocoWizardAuthSession extends McpAppAuthSession {
  agentName: string;
}

export interface KurocoWizardAuthAppOptions {
  /** The adapter object, or null when this screen has no Host. */
  host: McpAppAdapter | null;
  /** The registered Kuroco agent the wizard picked. */
  agentName: string;
  nextRequestId(): string;
  /** Called once per show, when the App is shown. */
  onShown(session: KurocoWizardAuthSession): void;
}

/**
 * The `showAuthApp` for one picked agent. The picked name is given to `createMcpAppAuthEntry`'s shown session,
 * and the gate's view is accepted only when it is that same name. A different name, or no Host, shows nothing.
 */
export function createKurocoWizardAuthApp(opts: KurocoWizardAuthAppOptions): (view: KurocoAuthView) => Promise<KurocoAuthAppOutcome> {
  const show = createMcpAppAuthEntry({
    host: opts.host,
    nextRequestId: opts.nextRequestId,
    onShown: (session) => opts.onShown({ ...session, agentName: opts.agentName }),
  });
  return async (view) => {
    if (!opts.host || view.agentName !== opts.agentName) return "unavailable";
    return show();
  };
}

/** #254: the Center's internal target name of Kuroco's auth App for one registered agent (packages/center/src/mcp-apps.ts KUROCO_AUTH_TARGET_PREFIX). */
export const KUROCO_AUTH_TARGET_PREFIX = "__kuroco_auth__:";
export const kurocoAuthTarget = (agentName: string): string => KUROCO_AUTH_TARGET_PREFIX + encodeURIComponent(agentName);
