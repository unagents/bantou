/**
 * bantou protocol v2 messages. Spec of record: messenger/PROTOCOL.md (schemas: messenger/protocol.json).
 * One JSON object goes in the messenger message text. The sender attaches `meta = MESSENGER_PROTOCOL`
 * ({ protocol: "bantou", version }). The destination is a center or a server only; the body never names a server or a worker.
 */

/** Body field `protocol`, always "bantou". */
export const PROTOCOL_NAME = "bantou" as const;

/** `callType` values. `exec` is accepted as a callType but has no defined `order` (a message with it is ignored). */
export type CallType = "invoke" | "reply" | "status" | "exec";

export interface MessageBase {
  protocol: typeof PROTOCOL_NAME;
  callType: CallType;
  order: string;
}

/** `schema` of launch: the center's schema server (`url` = its /mcp/schemas). openspec-mcp receives only `url`, as the `schemaSource` query of its connection URL. */
export interface SchemaDiscovery {
  type: "http";
  /** URL of the center's `/mcp/schemas`. Non-empty. */
  url: string;
  /** Optional (2.2.0: no `Authorization` is required; a 2.1.0 center sends `{ Authorization }`). */
  headers?: Record<string, unknown>;
}

/**
 * Where the center is (protocol 2.1.0). The center declares it; the server keeps the latest one per center name (the sender).
 * The worker's tracker opens `ws://<host>:<port>/ws/worker?token=<token>` (WORKER_WS_PATH) on every host at once and uses the first that opens.
 */
export interface CenterEndpoint {
  /** Candidate addresses of the center, in the center's order. IP strings (IPv6 without brackets); a DNS name only when the user wrote one. At least one, each non-empty. */
  hosts: string[];
  /** The center's http port (1-65535). */
  port: number;
  /** Token of the worker ws (the derived token; the same value as in `ws`). Non-empty. */
  token: string;
}

/** Path of the center's worker ws. Fixed by the protocol (not a field). */
export const WORKER_WS_PATH = "/ws/worker" as const;

/** The ws URL of one candidate host of `center`. An IPv6 address gets brackets. */
export function centerWsUrl(center: Pick<CenterEndpoint, "port" | "token">, host: string): string {
  const h = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `ws://${h}:${center.port}${WORKER_WS_PATH}?token=${encodeURIComponent(center.token)}`;
}

/** The ws URLs of all candidate hosts of `center`, in order, without duplicates. */
export function centerWsUrls(center: CenterEndpoint): string[] {
  return [...new Set(center.hosts.map((h) => centerWsUrl(center, h)))];
}

/** center -> server: start a worker for the cap `parent-id`. */
export interface LaunchMessage extends MessageBase {
  callType: "invoke";
  order: "launch";
  /** Name of the cap. Non-empty. */
  "parent-id": string;
  /** Model of the worker (MODEL_PATTERN). Optional; absent means no --model. */
  model?: string;
  /** The work to do. Non-empty. */
  prompt: string;
  /** Destination of the center's ws: one URL. Required (a 2.0.0 server uses only this). A 2.1.0 server uses it only when `center` is absent. Non-empty. */
  ws: string;
  /**
   * Where the center is (2.1.0). Optional; absent in a launch of a 2.0.0 center. isLaunchMessage does not check its shape:
   * the receiver checks it with isCenterEndpoint and handles the launch as one without `center` when it does not pass.
   */
  center?: unknown;
  /** Where the center's schema server is. Optional. */
  schema?: SchemaDiscovery;
  /**
   * Arguments the server adds to the worker's claude (2.3.0), as-is, after its own extraArgs and before `--model`,
   * `--session-id` / `--resume` and `--`. Optional; absent means none (a 2.2.0 center). Each item is one argument.
   */
  workerArgs?: string[];
  /**
   * 2.5.0: the plugin that runs the worker (isValidPluginId). Optional; absent = the Claude path as before.
   * A 2.4.0 server ignores it and runs Claude: the sender must check the server's `plugins` (pluginSupport) first.
   * With a pluginId other than "claude", `model` and `workerArgs` (Claude's arguments) must be absent.
   */
  pluginId?: string;
  /** 2.5.0: a model id of the plugin's catalog (isValidModelId). Optional; needs `pluginId`; not together with `model`. */
  modelId?: string;
}

/** center -> server: stop the workers of the cap `parent-id`. */
export interface StopMessage extends MessageBase {
  callType: "invoke";
  order: "stop";
  /** Name of the cap. Non-empty. */
  "parent-id": string;
}

/** center -> server: the answer to a worker's question. */
export interface AnswerMessage extends MessageBase {
  callType: "reply";
  order: "answer";
  /** Non-empty. */
  "session-id": string;
  /** The answer text (may be empty). */
  content: string;
}

/** center -> server: approve what the worker asked to do. */
export interface ApproveMessage extends MessageBase {
  callType: "reply";
  order: "approve";
  /** Non-empty. */
  "session-id": string;
}

/** center -> server: reject what the worker asked to do. */
export interface RejectMessage extends MessageBase {
  callType: "reply";
  order: "reject";
  /** Non-empty. */
  "session-id": string;
}

/** center -> server: ask for the server's version. The server answers with ServerInfoReply. */
export interface ServerInfoMessage extends MessageBase {
  callType: "status";
  order: "server-info";
}

/** server -> the sender of server-info: the npm `bantou` version of the running server. */
export interface ServerInfoReply extends MessageBase {
  callType: "status";
  order: "server-info";
  /** x.y.z */
  version: string;
  /** 2.4.0: the worker parallelism of the server. Absent = the server cannot change it (older than 2.4.0). */
  maxParallel?: MaxParallelState;
  /**
   * 2.5.0: the plugins this server can run. Absent = an older server (only Claude, by the old launch).
   * Read it with pluginSupport(): a list in another shape is "unknown". It has no value, path or credential.
   */
  plugins?: PluginInfo[];
}

/** Limits of `plugins` (2.5.0). A list over a limit is treated as malformed (unknown). */
export const PLUGINS_MAX = 16;
export const PLUGIN_MODELS_MAX = 64;
export const PLUGIN_MODEL_LABEL_MAX = 100;
export const PLUGIN_REASON_CODE_MAX = 64;
export const PLUGIN_REASON_MESSAGE_MAX = 200;

/** 2.5.0: a model the user can choose for a plugin. */
export interface PluginModelInfo {
  /** The modelId of launch (isValidModelId). */
  id: string;
  /** Display name (1-100 characters). */
  label: string;
}

/** 2.5.0: why a plugin cannot run. */
export interface PluginUnavailableReason {
  /** `/^[a-z][a-z0-9_-]*$/`, at most 64 characters (for example "not-installed", "sdk-missing", "not-authenticated"). */
  code: string;
  /** A short text (at most 200 characters). Never a path or a credential. */
  message: string;
}

/** 2.5.0: one plugin of server-info's `plugins`. */
export interface PluginInfo {
  /** isValidPluginId. Unique in the list. */
  id: string;
  /** true = can run now. */
  available: boolean;
  /** Required when `available` is false (and only then). */
  reason?: PluginUnavailableReason;
  /** The models to choose (at most 64). */
  models: PluginModelInfo[];
}

/** 2.5.0: the answer of pluginSupport(). `unknown` = the sender cannot tell from server-info. */
export type PluginSupport =
  | { status: "supported"; models?: PluginModelInfo[] }
  | { status: "unavailable"; reason: PluginUnavailableReason }
  | { status: "unknown" };

/** 2.4.0: the worker parallelism of a server. */
export interface MaxParallelState {
  /** session.maxParallel in config.json (1-32), or null when it is not set. */
  setting: number | null;
  /** The default when it is not set (6). */
  default: number;
  /** The value in effect (setting, or default when null). */
  effective: number;
}

/** center -> server (2.4.0): set the worker parallelism. `maxParallel` is an integer 1-32, or null = back to the default. The server answers with MaxParallelReply. */
export interface MaxParallelMessage extends MessageBase {
  callType: "invoke";
  order: "max-parallel";
  /** Unique id made by the center for this request (non-empty). The server returns it in the answer. */
  requestId: string;
  /** 1-32 or null. Any other value is answered with `ok: false`. */
  maxParallel: number | null;
}

/** server -> the sender of max-parallel (2.4.0). `ok: true` with the new state, or `ok: false` with `error` and the unchanged state. */
export type MaxParallelReply = MessageBase & {
  callType: "invoke";
  order: "max-parallel";
  /** The requestId of the max-parallel this answers. */
  requestId: string;
  maxParallel: MaxParallelState;
} & ({ ok: true } | { ok: false; error: string });

/** center -> server (2.1.0): where the center is now. Sent when the center starts, when its addresses change, and as the answer to CenterInfoRequest. No answer. */
export interface CenterInfoMessage extends MessageBase {
  callType: "status";
  order: "center-info";
  center: CenterEndpoint;
}

/** server -> center (2.1.0): ask where the center is. The center answers with CenterInfoMessage. */
export interface CenterInfoRequest extends MessageBase {
  callType: "status";
  order: "center-info";
}

/** Messages a server receives (center -> server). */
export type ServerMessage =
  | LaunchMessage
  | StopMessage
  | AnswerMessage
  | ApproveMessage
  | RejectMessage
  | ServerInfoMessage
  | CenterInfoMessage
  | MaxParallelMessage;

/** All 11 messages of the protocol. */
export type BantouMessage = ServerMessage | ServerInfoReply | CenterInfoRequest | MaxParallelReply;

// -- reply text ---------------------------------------------------------------

/** Heading of the user's answer in the reply text. */
export const REPLY_ANSWER_HEADING = "【ユーザー回答（原文）】";

/** Heading of the bantou responder's instruction in the reply text. */
export const REPLY_INSTRUCTION_HEADING = "【bantou 指示】";

/**
 * Reply text sent to the asking peer:
 *
 *     【ユーザー回答（原文）】
 *     <answer>
 *
 *     【bantou 指示】
 *     <instruction>
 */
export function formatReply(answer: string, instruction: string): string {
  return `${REPLY_ANSWER_HEADING}\n${answer}\n\n${REPLY_INSTRUCTION_HEADING}\n${instruction}`;
}
