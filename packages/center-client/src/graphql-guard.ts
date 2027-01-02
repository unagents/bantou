// What the web backend lets through to the center's `/graphql` (the web's old guards, kept for GraphQL):
// the mutations the web may call (the same basis as `WEB_ALLOWED_TOOLS`) and no write of the center-only settings
// (`CENTER_ONLY_KEYS`). Anything that cannot be checked is refused. Queries and subscriptions are read-only and pass.

import { Kind, parse, valueFromASTUntyped, type FieldNode, type OperationDefinitionNode } from "graphql";
import { CENTER_ONLY_REFUSAL, hasCenterOnlyKey } from "./tool-policy.ts";

/**
 * The mutations the web may call. `WEB_ALLOWED_TOOLS` minus what the web UI no longer uses (`replyWorker`: a worker's
 * question goes to the cap directly in v2). Not here on purpose: any session deletion (the desktop UI does not use it) and the center update (the web does not offer it).
 */
export const WEB_ALLOWED_MUTATIONS: readonly string[] = [
  "createSession",
  "updateSession",
  "sleepSession",
  "wakeSession",
  "stopSession",
  "updateSessionSettings",
  "updateCenterSettings",
  "startSessionLogin",
  "submitSessionLoginCode",
  "restartSession",
  "setSessionModel",
  "setRemoteAgent",
  "removeRemoteAgent",
  "terminalInput",
  "terminalResize",
  "attachToSession",
  // the desktop's approval and server operations (`packages/ui`); not the center update (`checkCenterUpdate`, `startCenterUpdate`)
  "resolveApproval",
  "rejectApproval",
  "revokeApproval",
  "setServerMaxParallel",
  // named agents: the web does the same as the desktop (decision U1 = B); the center checks the path itself
  "createNamedAgent",
  "updateNamedAgent",
  "setDefaultAgent",
  "deleteNamedAgent",
  "deleteNamedAgentWithHandover",
  "checkAgentExecutable",
  // a named agent's login (the same as the desktop); the center refuses a default agent and checks the code itself
  "startAgentLogin",
  "submitAgentLoginCode",
  "cancelAgentLogin",
  "checkAgentLogin",
  // pasting a credential (the same as the desktop); the center checks the form and the token itself. The value is never logged (variables are not recorded)
  "submitAgentCredential",
  // switching a session's agent (the same screen as the desktop); the center applies the same safety check
  "setSessionAgent",
  // the request detail of the changes list: deleting one request (and its change) from OpenSpec MCP (not a session deletion)
  "deleteSessionRequest",
  // the conversation view (design conversation-view.md 3.2, C1): a message and stopping the turn, the same as the desktop
  "sendMessage",
  "interrupt",
  // C2: answering a question (permission, plan, AskUserQuestion, the center's launch gate); the first reply wins
  "answerAsk",
  // L4: the permission mode of a session (the user's decision: the web does the same as the desktop)
  "setPermissionMode",
  // decision D127: the settings screen's per-agent items (`setSessionAgentOption`). The center accepts only a key the agent's descriptor lists (today none: `model` has its own mutation), a value within length / no control chars / the listed choices, and it takes effect at the next launch. Not stronger than setPermissionMode or updateSessionSettings
  "setSessionAgentOption",
  // the temporary chat (design temp-chat.md): open / close the sub cap of a session (its conversation key is `<name>#temp`)
  "openTempChat",
  "closeTempChat",
  // agent plugin management (external-plugin-catalog §2.2): the web does the same as the desktop; the center allows only a desktop-kind key (FORBIDDEN otherwise) and checks the input by the shared contract
  "addAgentPlugin",
  "setAgentPluginEnabled",
  "removeAgentPlugin",
  "setAgentPluginExecution",
  // the settings App of a connection (#290, docs/design/mcp-apps-web-settings.md): only with the user's subject, and an open only with `settingsOnly: true` (see below). The center limits what the App may do
  "mcpAppOpen",
  "mcpAppCallTool",
  "mcpAppReadResource",
  // #286: the relay's path for a form the App was given (packages/center/src/mcp-apps.ts authPage); it spends the URL
  "mcpAppAuthPage",
  "mcpAppCancel",
  "mcpAppClose",
];
const allowed = new Set(WEB_ALLOWED_MUTATIONS);
const MCP_APP_MUTATIONS: ReadonlySet<string> = new Set(["mcpAppOpen", "mcpAppCallTool", "mcpAppReadResource", "mcpAppAuthPage", "mcpAppCancel", "mcpAppClose"]);

/** The header that tells the center which web user a request is for (packages/center/src/graphql/context.ts). Set by the backend only. */
export const WEB_SUBJECT_HEADER = "x-bantou-web-subject";
/** The header that tells the center the public origin of this Web (#286): the `Origin` the guard has checked. Set by the backend only. */
export const WEB_ORIGIN_HEADER = "x-bantou-web-origin";
/** A subject: the SHA-256 (hex) of the verified email. */
export const isWebSubject = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** Mutations whose `settings` argument can carry a center-only key. */
const SETTINGS_MUTATIONS: ReadonlySet<string> = new Set(["createSession", "updateSessionSettings", "updateCenterSettings"]);

export interface GuardRefusal {
  status: number;
  message: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The reason a POST body is refused, or undefined to forward it. Holds no value of the request. `subject`: the verified web user (needed by the MCP Apps mutations only). */
export function graphqlRefusal(bodyText: string, subject?: string): GuardRefusal | undefined {
  let json: unknown;
  try {
    json = JSON.parse(bodyText);
  } catch {
    return { status: 400, message: "body は JSON で渡す" };
  }
  if (!isObj(json) || typeof json.query !== "string") return { status: 400, message: "body は query を持つ JSON のオブジェクトで渡す" };
  const variables = isObj(json.variables) ? json.variables : {};
  let doc;
  try {
    doc = parse(json.query);
  } catch {
    return { status: 400, message: "GraphQL の document として読めない" };
  }
  // every mutation in the document is checked, whichever `operationName` selects
  for (const def of doc.definitions) {
    if (def.kind !== Kind.OPERATION_DEFINITION || def.operation !== "mutation") continue;
    const r = mutationRefusal(def, variables, subject);
    if (r) return r;
  }
  return undefined;
}

function mutationRefusal(op: OperationDefinitionNode, variables: Record<string, unknown>, subject: string | undefined): GuardRefusal | undefined {
  for (const sel of op.selectionSet.selections) {
    // a fragment at the root could bring in a field not checked here
    if (sel.kind !== Kind.FIELD) return { status: 403, message: "mutation の直下に fragment は使えない" };
    const field: FieldNode = sel;
    const name = field.name.value;
    if (name === "__typename") continue;
    if (!allowed.has(name)) return { status: 403, message: `web からは呼べない mutation: ${name}` };
    if (MCP_APP_MUTATIONS.has(name)) {
      if (!isWebSubject(subject)) return { status: 403, message: "利用者を確かめられない要求では App を使えない" };
      // a literal, not a variable: a center that does not know the argument (an older one, which would open without limits) refuses the document
      const only = field.arguments?.find((a) => a.name.value === "settingsOnly")?.value;
      if (name === "mcpAppOpen" && !(only?.kind === Kind.BOOLEAN && only.value)) return { status: 403, message: "web から開けるのは設定用の App だけ（settingsOnly: true が要る）" };
      continue;
    }
    if (!SETTINGS_MUTATIONS.has(name)) continue;
    const arg = field.arguments?.find((a) => a.name.value === "settings");
    if (!arg) continue;
    if (arg.value.kind === Kind.VARIABLE) {
      // a variable is looked at only with a value actually sent; a default (or no value at all) is not checked here, so it is refused
      const varName = arg.value.name.value;
      if (!Object.prototype.hasOwnProperty.call(variables, varName)) {
        return { status: 403, message: "settings の変数には variables で値を渡す（既定値だけの変数は使えない）" };
      }
      const def = op.variableDefinitions?.find((d) => d.variable.name.value === varName);
      if (def?.defaultValue) {
        const dv = valueFromASTUntyped(def.defaultValue, {});
        if (isObj(dv) && hasCenterOnlyKey(dv)) return { status: 403, message: CENTER_ONLY_REFUSAL };
      }
    } else if (arg.value.kind !== Kind.OBJECT) {
      continue; // null or another literal: no key to write
    }
    const v = valueFromASTUntyped(arg.value, variables);
    if (isObj(v) && hasCenterOnlyKey(v)) return { status: 403, message: CENTER_ONLY_REFUSAL };
  }
  return undefined;
}
