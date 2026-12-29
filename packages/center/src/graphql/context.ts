import type { NamedAgentStore } from "../named-agents.js";
import type { AgentLoginManager } from "../agent-login.js";
import type { AgentAuthState } from "../agent-auth.js";
import type { AgentCredential } from "../agent-credential.js";
import type { Approvals } from "../approvals.js";
import type { ClientIdentity } from "../client-identity.js";
import type { CenterUpdate } from "../center-update.js";
import type { Config } from "../config.js";
import type { Core } from "../core.js";
import type { EventHub } from "../events.js";
import type { LoginFlow } from "../login.js";
import type { Logger } from "../log.js";
import type { SessionChangeWithStatus } from "../session-changes.js";
import type { RequestArtifactContent } from "../request-artifact.js";
import type { DeletedRequest } from "../request-delete.js";
import type { RequestDetail } from "../request-detail.js";
import type { Resessioner } from "../resession.js";
import type { RemoteControlSupervisor } from "../remote-control.js";
import type { RemoteAgents } from "../remote-agents.js";
import type { RemoteManager } from "../remotes.js";
import type { ServerLink } from "../server-link.js";
import type { SessionManager } from "../sessions.js";

/**
 * resolver が center の service に入る口。`createCenterServer`（server.ts、MCP の道具）に渡す物と同じ service を
 * 同じ形で持つ（MCP の道具と GraphQL が同じ関数を呼ぶ）。daemon.ts が 1 度だけ作って渡す。
 * resolver は `tools.ts` の関数でなく、ここの service（SessionManager など）を呼ぶ（設計書 5.2）。
 */
export interface GraphqlServices {
  /** カタログの同期の確かめのきっかけ（reportDesktopUpdated が使う。無ければ受けるだけで何も出さない）。 */
  catalogSyncStatus?: () => import("../catalog-sync.js").ServerCatalogStatus[];
  catalogSync?: import("../catalog-sync-check.js").CatalogSyncTrigger;
  config: Config;
  supervisor: RemoteControlSupervisor;
  link: ServerLink;
  sessions: SessionManager;
  listSessionChanges: (session: string) => Promise<SessionChangeWithStatus[]>;
  /** session を眠らせる入口（引継ぎを書かせてから眠らせる。MCP の session_sleep と同じ resession.requestSleep。sessions.sleep は直接呼ばない）。 */
  resession: Pick<Resessioner, "requestSleep"> & Partial<Pick<Resessioner, "switchRefusal">>;
  remotes: RemoteManager;
  /** リモートの Server で動かすエージェントとモデルの保存・照合（protocol 2.5.0）。無ければ remoteAgents 系は断る。 */
  remoteAgents?: RemoteAgents;
  login: LoginFlow;
  /** pty 出力の queue と入力・サイズ変更の受け口（terminal 系）。 */
  core: Core;
  /** session 増減・最後の応答の通知（subscription の元）。 */
  events: EventHub;
  /** 添付の置き場の親（config の workspace。無ければ添付は断る）。 */
  workspace?: string;
  /** 承認の台帳。 */
  approvals: Approvals;
  /** center の更新（常駐の center-app の control socket への中継。docs/design/center-update-button.md）。 */
  centerUpdate: CenterUpdate;
  log: Logger;
  /** エージェントプラグイン管理（実行カタログ）。無ければ断る。 */
  pluginCatalog?: import("../plugin-catalog-admin.js").PluginCatalogAdmin;
  /** Kuroco の agent ごとの認証の照会（#143。照会だけ）。無ければ断る。 */
  kurocoAuth?: (agentName: string) => Promise<import("../kuroco-auth.js").AgentAuthView>;
  /** 名前をつけて保存した Kuroco の agent（#238。保存は認証の関門を通る）。無ければ断る。 */
  kurocoAgents?: import("../kuroco-agents.js").KurocoAgentStore;
  /** MCP Apps（登録済みの接続の UI の仲介。docs/design/mcp-apps-host.md）。無ければ mcpApp 系は断る。 */
  mcpApps?: import("../mcp-apps.js").McpApps;
  /** 名前つきの agent（agents.json）。無ければ namedAgents 系は断る。 */
  namedAgents?: NamedAgentStore;
  /** その agent を使う session の名前（削除の判定と一覧の数）。 */
  namedAgentSessions?: (id: string) => string[];
  /** 削除の引き継ぎ（見積り・結果）。 */
  agentHandover?: import("../agent-delete-handover.js").AgentDeleteHandover;
  /** 名前つきの agent の login（無ければ login 系は断る、一覧の login は UNKNOWN）。 */
  agentLogin?: AgentLoginManager;
  /** agent の login の状態の導出と通知（namedAgentChanged の元）。無ければ何も流れない。 */
  agentAuth?: AgentAuthState;
  /** クレデンシャルの貼り付け（submitAgentCredential の実体）。無ければ断る。 */
  agentCredential?: AgentCredential;
  /** 依頼 1 件の詳細（開くたびに OpenSpec MCP を読む。答えを残さない）。 */
  readSessionRequest: (session: string, id: string) => Promise<RequestDetail>;
  /** 成果物の中身（開くたびに読む。残さない）。 */
  readSessionRequestArtifact: (session: string, id: string, name: string, capability?: string) => Promise<RequestArtifactContent>;
  /** 依頼の削除（直前に list を読み直して判断する。送った後の失敗は送り直さない）。 */
  deleteSessionRequest: (session: string, id: string) => Promise<DeletedRequest>;
}

/** resolver の第 3 引数。リクエストごとに作る。認証は http.ts が済ませてから渡す。 */
export interface GraphqlContext {
  services: GraphqlServices;
  /** 呼び出し元が center を起動した所か（launcher.ts の鍵が header と合う）。画面の出し分けにだけ使う。 */
  launcher: boolean;
  /** 呼び出し元の鍵の種類（http.ts の認証の結果）。無ければ確定・取り消しは断る。 */
  client?: ClientIdentity;
}
