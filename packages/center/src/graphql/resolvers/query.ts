import { CONVERSATION_VIEW_NOTICE, PROTOCOL_FEATURES } from "../../conversation-compat.js";
import { GraphQLError } from "graphql";
import { estimateView } from "./mutation.js";
import type { ApprovalStatus } from "../../approvals.js";
import type { GraphqlContext } from "../context.js";
import type { NamedAgent } from "../../named-agents.js";
import type { AgentAuthView } from "../../agent-auth.js";
import { executableFor, listAgents, settleProbesForList } from "../../agents/registry.js";
import { catalogFor, refreshCodexCatalog } from "../../agent-catalogs.js";
import { appVersion } from "../../version.js";
import { SESSION_NAME } from "../../sessions.js";
import { RepoError } from "../../project-repo/contract.js";
import type { GithubConnectFlowView, GithubInstallationView } from "../../project-repo/github/index.js";
import { describeSystemInstructions } from "../../system-instructions.js";
import { claudeModelChoices } from "@agent-hand/bantou-agent-bridge/plugins/claude";

/**
 * Query の resolver。schema-query.ts の field と 1 対 1。
 * center の service（ctx.services）を、MCP の道具（tools.ts）と同じ関数・同じ引数で呼ぶ。
 * 決定 6: launcher 鍵で守っていた項目（memory / mcpServers など）も絞らずに返す（`withoutLauncherKeys` を通さない）。
 */
/** loginStatus → 古い login の値（A.5 の対応表）。 */
const STATUS_TO_LOGIN: Record<string, string> = { SIGNED_IN: "OK", NEEDS_LOGIN: "NONE", IN_PROGRESS: "IN_PROGRESS", CHECKING: "UNKNOWN", UNAVAILABLE: "UNKNOWN" };
/** 定義の defaultModelId が今の catalog に在るか。未定は null。catalog が得られない・id が無いは false（id は替えない）。 */
const modelUsable = (kind: string, id: string | undefined): boolean | null => (id ? (catalogFor(kind)?.models.some((m) => m.id === id) ?? false) : null);

const NO_AUTH: AgentAuthView = { status: "UNAVAILABLE", reason: "確かめられなかった", expiresAt: null, checkedAt: null };

/** NamedAgent の GraphQL の形（login 系は agentAuth の導出。版は検査の時だけ）。 */
export function namedAgentView(a: NamedAgent, sessions: string[], v: { version: string | null; versionReason: string | null; warning?: string | null } = { version: null, versionReason: null }, auth: AgentAuthView = NO_AUTH, method: string | null = null) {
  return {
    id: a.id, name: a.name, kind: a.kind, isDefault: a.isDefault, path: a.path ?? null, version: v.version, versionReason: v.versionReason, warning: v.warning ?? null,
    login: STATUS_TO_LOGIN[auth.status] ?? "UNKNOWN", sessions, sessionCount: sessions.length,
    loginStatus: auth.status, loginReason: auth.reason, loginExpiresAt: auth.expiresAt, loginHome: a.home === "terminal" ? "TERMINAL" : "OWN", loginMethod: method ?? (a.method ? a.method.toUpperCase() : a.home !== "terminal" && auth.pastedToken ? "TOKEN" : null), checkedAt: auth.checkedAt,
    color: a.color, isNewSessionDefault: a.isNewSessionDefault, defaultModelId: a.defaultModelId ?? null, defaultModelUsable: modelUsable(a.kind, a.defaultModelId),
  };
}

type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

/** service が投げた Error は message ごと client に返す（MCP の道具の `{ error }` と同じ。包まないと mask されて message が消える）。 */
function fail(e: unknown): never {
  if (e instanceof GraphQLError) throw e;
  throw new GraphQLError(e instanceof Error ? e.message : String(e));
}

/** リポジトリの接続の失敗（RepoError）を、理由の文と code（extensions.repoCode）つきで返す。文に秘密の値は入っていない（provider の決まり）。 */
/** GitHub の installation の候補を GraphQL の形にする（id は文字列。Int の幅を超えても壊れない）。 */
export const githubInstallationView = (i: GithubInstallationView) => ({ installationId: String(i.installationId), login: i.login, acceptable: i.acceptable, reason: i.reason ?? null, connection: i.connection ?? null });
/** GitHub の接続の流れを GraphQL の形にする。 */
export const githubFlowView = (f: GithubConnectFlowView) => ({
  flowId: f.flowId,
  state: f.state,
  userCode: f.userCode ?? null,
  verificationUri: f.verificationUri ?? null,
  expiresAt: f.expiresAt,
  installUrl: f.installUrl,
  login: f.login ?? null,
  installations: f.installations ? f.installations.map(githubInstallationView) : null,
  message: f.message ?? null,
});
/** 画面から来た installation の id（数字の文字列）を数にする。形が違えば断る。 */
export function githubInstallationIds(v: unknown): number[] {
  const list = Array.isArray(v) ? v : [];
  return list.map((x) => {
    if (typeof x !== "string" || !/^[1-9][0-9]{0,15}$/.test(x)) throw new RepoError("failed", "installation の id の形でない");
    return Number(x);
  });
}

export function repoFailed(e: unknown): GraphQLError {
  if (e instanceof GraphQLError) return e;
  if (e instanceof RepoError) return new GraphQLError(e.message, { extensions: { code: "OPERATION_FAILED", repoCode: e.code } });
  // 想定外の Error の文は返さない（何が入っているか分からない）
  return new GraphQLError("リポジトリの接続の操作に失敗した", { extensions: { code: "OPERATION_FAILED", repoCode: "failed" } });
}

/** MCP の道具の `z.string().regex(SESSION_NAME)` と同じ検査。 */
function checkSessionName(name: string): string {
  if (!SESSION_NAME.test(name)) throw new GraphQLError("session の名前は英数字と _ - のみ");
  return name;
}

/** center の起動の途中なら、session の記録を読み終えるまで待つ（空の一覧から「無い」と答えない）。上限を過ぎたら理由つきの error。 */
const loaded = async (services: GraphqlContext["services"]): Promise<void> => {
  try { await services.sessions.whenLoaded?.(); } catch (e) { fail(e); }
};

export const queryResolvers: Record<string, Resolver> = {
  // session_list。reachable / reason は「一覧を信用できるか」の印。GraphQL に届いた時点で center には聞けているが、center が sessions.json を読めていない間は一覧が欠けているので、
  // 聞けなかった時と同じに返す（画面は今までの一覧・下書きを捨てず、理由を出す）。起動の途中で記録を読んでいる間も同じ（読み終えると sessionsChanged が出て、画面が取り直す）。agent-sessions.json だけ読めない時は、claude の session は普段どおり使えるので理由だけを載せる
  sessions: (_p, _a, { services }) => {
    const p = services.sessions.recordsProblem?.() ?? null;
    return { sessions: services.sessions.list(), reachable: p?.all !== true, reason: p?.reason ?? null };
  },

  agentLoginAttempt: (_p, args, { services }) => services.agentLogin?.agentLoginAttempt(String(args.attemptId)) ?? null,
  agentDeleteEstimate: async (_p, args, { services }) => {
    if (!services.agentHandover) throw new GraphQLError("削除の見積りを扱えない center", { extensions: { code: "OPERATION_FAILED" } });
    try { await services.sessions?.whenLoaded?.(); return estimateView(await services.agentHandover.estimate(String(args.id))); } catch (e) { throw new GraphQLError(e instanceof Error ? e.message : String(e), { extensions: { code: "OPERATION_FAILED" } }); }
  },
  namedAgents: async (_p, args, { services }) => {
    const store = services.namedAgents;
    if (!store) return fail(new Error("名前つきの agent を扱えない center"));
    const refresh = args.refreshVersions === true;
    const list = await store.list();
    // 覚えが無い・60 秒より古い行の確認を裏で始める（待たない。前の結果が在る行は前の結果のまま返す）
    services.agentAuth?.checkAll("list");
    return Promise.all(list.map(async (a) => namedAgentView(a, services.namedAgentSessions?.(a.id) ?? [], await store.versionOf(a, refresh), services.agentAuth?.statusOf(a.id))));
  },

  defaultAgentId: async (_p, _a, { services }) => (services.namedAgents ? await services.namedAgents.defaultId() : null),

  agents: async () => {
    await settleProbesForList(); // 毎回、確かめの答えを上限つきで待つ
    // 一覧を開いた時: Codex の追加のモデルを裏で取り直す（待たない。間隔・失敗の決まりは refreshCodexCatalog）
    const codex = listAgents().find((a) => a.id === "codex");
    if (codex?.available) refreshCodexCatalog({ codexPath: executableFor("codex", { path: "claude", source: "PATH" }).path });
    return listAgents().map((a) => {
      const cat = catalogFor(a.id);
      // claude は版つきの実 ID だけを出す（通称・default は catalog に残し、保存済みの値を解くのにだけ使う。#160）
      const shown = cat ? (a.id === "claude" ? claudeModelChoices(cat) : { models: cat.models, recommendedModelId: cat.recommendedModelId as string | null }) : null;
      return { ...a, models: (shown?.models ?? []).map((m) => ({ id: m.id, label: m.label })), recommendedModelId: shown?.recommendedModelId ?? null, catalogAvailable: cat !== null, catalogReason: cat ? null : "モデルの一覧を用意できない（選べない）" };
    });
  },

  session: async (_p, args, { services }) => {
    await loaded(services);
    return services.sessions.list().find((s) => s.name === args.name) ?? null;
  },

  sessionChanges: async (_p, args, { services }) => {
    try {
      return await services.listSessionChanges(checkSessionName(String(args.session)));
    } catch (e) {
      return fail(e);
    }
  },

  sessionSettings: async (_p, args, { services }) => {
    await loaded(services);
    try {
      return services.sessions.getSettings(checkSessionName(String(args.name))).settings;
    } catch (e) {
      return fail(e);
    }
  },

  agentPluginCatalog: (_p, _a, { services }) => {
    if (!services.pluginCatalog) throw new GraphQLError("実行カタログが使えない", { extensions: { code: "OPERATION_FAILED" } });
    return services.pluginCatalog.list();
  },
  agentPluginCatalogSync: (_p, _a, { services }) => services.catalogSyncStatus?.() ?? [],
  centerSettings: async (_p, _a, { services }) => {
    await loaded(services);
    return services.sessions.getCenterSettings().settings;
  },

  // center_info。launcher は画面の出し分けの印（権限ではない。決定 6）。centerSettings の中には入れない
  centerInfo: (_p, _a, { services, launcher, client }) => ({
    workspace: services.config.workspace ?? null,
    launcher,
    clientKind: client?.kind ?? null,
    systemInstructions: describeSystemInstructions(),
    protocolFeatures: [...PROTOCOL_FEATURES],
  }),

  centerVersion: () => ({ version: appVersion() ?? null, protocolFeatures: [...PROTOCOL_FEATURES] }),

  // remote_list（owner を付けない呼び出し = 全件）
  remotes: async (_p, _a, { services }) => {
    try { await services.remotes.whenLoaded?.(); } catch (e) { fail(e); }
    return services.remotes.list({});
  },

  // broker に protocol「bantou」で登録されている peer（ServerLink.listServers = listPeers(protocol: "bantou")）。version は server-info の答えの控え
  servers: async (_p, _a, { services }) => {
    try {
      return (await services.link.listServers()).map((s) => ({
        name: s.name,
        host: s.host,
        protocol: s.protocol,
        lastSeen: s.last_seen,
        version: services.link.serverVersionOf(s.name) ?? null,
      }));
    } catch (e) {
      return fail(e);
    }
  },

  serverMaxParallel: (_p, _a, { services }) => services.link.listMaxParallel(),

  remoteAgentServers: async (_p, _a, { services }) => {
    try {
      if (!services.remoteAgents) throw new Error("remoteAgents が使えない");
      const r = await services.remoteAgents.servers();
      return {
        brokerError: r.brokerError,
        servers: r.servers.map((e) => ({
          name: e.name,
          connected: e.connected,
          state: e.state,
          version: e.version,
          agents: e.capabilities?.agents.map((a) => ({ pluginId: a.pluginId, models: a.models, defaultModelId: a.defaultModelId ?? null })) ?? null,
          message: e.message,
        })),
      };
    } catch (e) {
      return fail(e);
    }
  },

  rcStatus: (_p, _a, { services }) => services.supervisor.list(),

  // GET /sessions/<n>/output?after= の取り直し。購読は同期で続きを渡すので、集めてすぐ外す
  terminalOutputSince: (_p, args) => {
    checkSessionName(String(args.session));
    // E2-1: 続きは無い。まだ案内を受け取っていない時（after 無し）だけ案内の 1 行を 1 chunk で返す
    const after = typeof args.after === "number" ? args.after : undefined;
    const data = Buffer.from(`${CONVERSATION_VIEW_NOTICE}\r\n`).toString("base64");
    return { chunks: after === undefined ? [{ id: 0, data }] : [], reset: false };
  },

  // 常駐の center-app の socket の status だけ（外へ通信しない。socket の不調は canUpdate: false で返し、投げない）
  centerUpdate: (_p, _a, { services }) => services.centerUpdate.view(),

  repoConnections: (_p, _a, { services }) => services.repo?.list() ?? [],
  repoConnectionRepos: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      return await services.repo.listRepos(String(args.connection));
    } catch (e) {
      throw repoFailed(e);
    }
  },
  // GitHub の接続の流れ（#225）。返す物に token・device code は無い
  githubConnectStatus: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      return githubFlowView(await services.repo.github.connectStatus(String(args.flowId)));
    } catch (e) {
      throw repoFailed(e);
    }
  },
  githubInstallations: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      const r = await services.repo.github.installations(String(args.connection));
      return { login: r.login, installUrl: r.installUrl ?? null, installations: r.installations.map(githubInstallationView) };
    } catch (e) {
      throw repoFailed(e);
    }
  },
  pendingApprovals: (_p, _a, { services }) => services.approvals.list({ status: ["asked"] }),

  approvals: (_p, args, { services }) =>
    services.approvals.list({
      ...(typeof args.session === "string" ? { session: args.session } : {}),
      ...(Array.isArray(args.status) ? { status: args.status as ApprovalStatus[] } : {}),
    }),
};
