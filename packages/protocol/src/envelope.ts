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
   * 2.5.0: the agent and model the worker runs. Optional. Absent = the launch of 2.4.0 and before, unchanged (`model` / `workerArgs`).
   * A launch whose `agentSelection` is present but invalid is not read as an old launch: see classifyLaunch.
   * A server without `workerCapabilities` may ignore this item and run Claude, so send it only to a server whose `workerCapabilities` lists it (checkAgentSelection).
   */
  agentSelection?: AgentSelection;
  /**
   * 2.6.0: the id of this launch request. Required when `agentSelection.version` is 2 (the server prevents a double start with it, and answers a refusal with it).
   * Not read for a launch without a version 2 selection. Non-empty, without NUL.
   */
  requestId?: string;
}

/** 2.5.0 / 2.6.0: `agentSelection` of launch (version 1 or 2). */
export type AgentSelection = AgentSelectionV1 | AgentSelectionV2;

/** 2.6.0: `agentSelection` version 2. Adds the exact plugin version and the catalog revision the request was made from. Nothing else (no config body, source, credential or command). */
export interface AgentSelectionV2 {
  version: 2;
  /** isValidPluginId. */
  pluginId: string;
  /** isValidModelId. */
  modelId: string;
  /** Exact SemVer (no range, no "v" prefix). Required. */
  pluginVersion: string;
  /** The revision of the catalog the center looked at (a non-negative integer). Required. */
  catalogRevision: number;
  /** Versioned options of this request. The allowed set is empty for now (only an empty object). */
  agentOptions?: Record<string, never>;
}

/** 2.5.0: `agentSelection` version 1. Both ids are required. Nothing else (no CLI argument, env, executable path, credential or permission). */
export interface AgentSelectionV1 {
  version: 1;
  /** isValidPluginId. */
  pluginId: string;
  /** isValidModelId. */
  modelId: string;
  /** Only an empty object for now (a non-empty one is refused). */
  agentOptions?: Record<string, never>;
}

/** 2.5.0: why an agentSelection is refused. The first three come from the guard (classifyLaunch), the next two from checkAgentSelection / the server, `legacy-conflict` from the guard. */
export type AgentSelectionRejectReason =
  | "malformed"
  | "unsupported-version"
  | "unknown-plugin"
  | "unavailable-plugin"
  | "unknown-model"
  | "legacy-conflict";

/** 2.5.0: one model of an agent in `workerCapabilities`. */
export interface WorkerCapabilityModel {
  modelId: string;
  label: string;
}

/** 2.5.0: one agent the server can run now. */
export interface WorkerAgentCapability {
  pluginId: string;
  /** In the catalog's order. */
  models: WorkerCapabilityModel[];
  /** A modelId in `models`. */
  defaultModelId?: string;
}

/** 2.5.0: what the server can run now (server-info). Only usable agents, `agents` in pluginId order. No credential, external path or process setup. */
export interface WorkerCapabilities {
  launchSchemaVersion: 1;
  /** 2.6.0: the launch schema versions (`agentSelection.version`) the server accepts. Must contain 1 and may contain 2. Absent = [1]. */
  launchSchemaVersions?: number[];
  /** 2.6.0: catalog sync support. Absent = the server does not sync (do not send catalog messages). */
  catalogSync?: { version: 1 };
  agents: WorkerAgentCapability[];
}

/** 2.6.0: why a launch with a version 2 selection is refused (the server answers the parent with it, with the same `requestId`). */
export type LaunchRefusalReason =
  | "preparing"
  | "revision-unmatched"
  | "model-retired"
  | "unsupported"
  | "fetch-failed"
  | "disabled"
  | "auth-missing";

/** 2.6.0: shell of one catalog entry in a snapshot / delta. The wire only needs `pluginId`; other keys are kept as they are. The typed body is `CatalogEntry` (isCatalogEntry). */
export interface CatalogEntryShell {
  pluginId: string;
  [key: string]: unknown;
}

/** center -> server (2.6.0): the catalog was saved / is confirmed. The server asks back with CatalogQuery; the notice itself is not an applied state. No answer. */
export interface CatalogSyncNotice extends MessageBase {
  callType: "invoke";
  order: "catalog-sync";
  catalogId: string;
  revision: number;
}

/** server -> center (2.6.0): ask for the catalog. First time (nothing applied) both are absent; after that both are the applied ones. The center answers with CatalogResponse with the same requestId. */
export interface CatalogQuery extends MessageBase {
  callType: "status";
  order: "catalog-query";
  /** Unique id made by the server. The answer carries the same one. */
  requestId: string;
  catalogId?: string;
  revision?: number;
}

/** center -> server (2.6.0): the answer to CatalogQuery. */
export type CatalogResponse = MessageBase & {
  callType: "reply";
  order: "catalog-response";
  requestId: string;
} & (
    | { kind: "unchanged"; catalogId: string; revision: number }
    | {
        kind: "delta";
        catalogId: string;
        /** The schema version of the catalog body (Center's CatalogV1 `schemaVersion`, now 1). Required. */
        schemaVersion: number;
        /** The revision the delta applies on (the server's applied one). `revision` is the one after it, greater than fromRevision. */
        fromRevision: number;
        revision: number;
        changes: CatalogChange[];
      }
    | { kind: "snapshot"; catalogId: string; schemaVersion: number; revision: number; plugins: CatalogEntryShell[] }
  );

/** 2.6.0: where the plugin is distributed from: `{ type: "https", url }`, the HTTPS URL of a version list (the one acquisition contract; the same one form as Center's source, provisional until Kuroco's contract is fixed). No other kind, no credential in the URL. The server hands it to the runtime of the host (Kuroco) and does not fetch it itself. */
export interface CatalogSource {
  type: "https";
  /** https only. No userinfo, query or fragment. */
  url: string;
}

/** 2.6.0: one artifact of the adopted version for one target (the same as Center's CatalogArtifact): the id and the SHA-256 (64 lowercase hex) of its archive. */
export interface CatalogArtifact {
  /** `<platform>-<arch>`; linux adds `-gnu` or `-musl` (e.g. linux-x64-gnu, darwin-arm64). */
  target: string;
  artifactId: string;
  sha256: string;
}

/** 2.6.0: typed execution settings. Non-secret fixed values only; no env, shell, command, path or credential. */
export interface CatalogExecution {
  modes: ("interactive" | "worker")[];
  /** Integer, 1000..600000. */
  startupTimeoutMs: number;
  settingsSchemaVersion: 1;
  /** Non-secret string / number / boolean values following the plugin's config schema. */
  settings?: Record<string, string | number | boolean>;
}

/** 2.6.0: the snapshot of what the plugin instance reports (modeled on Kuroco's `info` of preparePlugin). Provisional shape: to be aligned with Kuroco's contract once its info type is fixed. Tied to the adopted version. Never the local `ref`. */
export interface PluginInfoSnapshot {
  models: { modelId: string; label: string; default?: boolean }[];
  capabilities: string[];
  /** The plugin's config schema (a versioned JSON object, opaque here). */
  configSchema?: Record<string, unknown>;
}

/** 2.6.0: a catalog entry body (the same shape as Center's CatalogPlugin) as it goes on the wire in a snapshot / delta. */
export interface CatalogEntry extends CatalogEntryShell {
  enabled: boolean;
  source: CatalogSource;
  /** Exact SemVer of the adopted version. */
  pluginVersion: string;
  artifacts: CatalogArtifact[];
  contractVersion: string;
  execution: CatalogExecution;
  info?: PluginInfoSnapshot;
}

/** 2.6.0: the peers and the state a catalog message is checked against (checkCatalogResponse / checkCatalogSyncNotice). */
export interface CatalogCheckContext {
  /** The peer id of the registered center: the only master. Absent = no center is registered. */
  registeredCenter?: string;
  /** What the server applied. Absent = nothing applied (first sync). */
  applied?: { catalogId: string; revision: number };
}

/** 2.6.0: one change of a delta. `upsert` has `entry`; `disable` and `remove` have none. */
export type CatalogChange =
  | { op: "upsert"; pluginId: string; entry: CatalogEntryShell }
  | { op: "disable" | "remove"; pluginId: string };

/** 2.6.0: preparation state of one plugin. `reason` is required for `failed`. */
export interface PluginPrepareState {
  pluginId: string;
  /** The pluginVersion being prepared / ready. */
  pluginVersion?: string;
  state: "ready" | "preparing" | "failed";
  reason?: string;
}

/** server -> center (2.6.0): what the server applied (catalogId / revision) and the preparation state of each plugin, apart. Receiving a notice is not applying. */
export interface CatalogState extends MessageBase {
  callType: "status";
  order: "catalog-state";
  catalogId: string;
  revision: number;
  plugins: PluginPrepareState[];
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
   * 2.5.0: what the server can run now. Absent = a server that cannot be sent an agentSelection, whatever version it declares.
   * isServerInfoReply does not check its shape (the answer is still read for `version`): take it with readWorkerCapabilities (checkAgentSelection checks it too).
   */
  workerCapabilities?: WorkerCapabilities;
}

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
  | MaxParallelMessage
  | CatalogSyncNotice
  | CatalogResponse;

/** All 15 messages of the protocol (2.6.0 adds catalog-sync, catalog-query, catalog-response, catalog-state). */
export type BantouMessage = ServerMessage | ServerInfoReply | CenterInfoRequest | MaxParallelReply | CatalogQuery | CatalogState;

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
