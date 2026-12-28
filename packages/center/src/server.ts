import { describeSystemInstructions } from "./system-instructions.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import type { LoginFlow } from "./login.js";
import type { Approvals } from "./approvals.js";
import type { Resessioner } from "./resession.js";
import type { RemoteManager } from "./remotes.js";
import type { RemoteControlSupervisor } from "./remote-control.js";
import type { SessionManager } from "./sessions.js";
import type { ServerLink } from "./server-link.js";
import { packageVersion } from "./version.js";
import type { AgentWording } from "./agents/wording.js";
import type { SubDeps } from "./temp/temp-tools.js";
import { registerSessionTools, registerTools, type SessionMessenger } from "./tools.js";

/** 版は version.ts（compile した binary でも入る）。既存の import 先（server.js）のために再 export する。 */
export { packageVersion };

/** center の MCP server を組み立てる（transport は呼び出し側が繋ぐ）。 */
export function createCenterServer(deps: {
  config: Config;
  supervisor: RemoteControlSupervisor;
  link?: ServerLink;
  sessions: SessionManager;
  remotes: RemoteManager;
  /** center_info に出すシステム埋め込み指示の一覧。省略時は center に組み込みの部品（system-instructions.ts）。 */
  systemInstructions?: { id: string; version: number; title: string }[];
  /** session の再ログイン（pty 入力が要るので wrapper 経由の起動がある時だけ）。 */
  login?: LoginFlow;
  log?: Logger;
  /** 呼び出し元が center を起動した所か（外部記憶・追加の MCP の server を読み書きできる。launcher.ts）。 */
  launcher?: boolean;
  /** session_sleep の入口（引継ぎを書かせてから眠らせる）。省略時は sessions.sleep をそのまま呼ぶ。 */
  resession?: Pick<Resessioner, "requestSleep">;
  /** 承認の台帳（approval_list。読み取りだけ）。 */
  approvals?: Pick<Approvals, "list">;
  /** プロジェクトのリポジトリの接続（#226）。 */
  repo?: import("./project-repo/service.js").RepoService;
}): McpServer {
  const server = new McpServer({ name: "bantou-center", version: packageVersion() });
  registerTools(server, { ...(deps.resession ? { requestSleep: (name: string) => deps.resession!.requestSleep(name) } : {}), systemInstructions: deps.systemInstructions ?? describeSystemInstructions(), supervisor: deps.supervisor, ...(deps.link ? { link: deps.link } : {}), sessions: deps.sessions, remotes: deps.remotes, login: deps.login, workspace: deps.config.workspace, launcher: deps.launcher === true, ...(deps.approvals ? { approvals: deps.approvals } : {}), ...(deps.repo ? { repo: deps.repo } : {}), ...(deps.log ? { log: deps.log } : {}) });
  return server;
}

/** session 向け窓口（/mcp/session）の MCP server。owner = 認証済みの呼び出し元 session 名。 */
export function createSessionMcpServer(deps: { remotes: RemoteManager; link?: Pick<ServerLink, "serverVersionOf">; owner: string; resession?: Resessioner; approvals?: Approvals; messenger?: SessionMessenger; wording?: AgentWording; /** 役割 sub（一時チャット）。owner = main の session 名 */ sub?: SubDeps }): McpServer {
  const server = new McpServer({ name: "bantou-center-session", version: packageVersion() });
  registerSessionTools(server, { ...(deps.messenger ? { messenger: deps.messenger } : {}), remotes: deps.remotes, owner: deps.owner, ...(deps.link ? { link: deps.link } : {}), ...(deps.resession ? { resession: deps.resession } : {}), ...(deps.approvals ? { approvals: deps.approvals } : {}), ...(deps.wording ? { wording: deps.wording } : {}), ...(deps.sub ? { sub: deps.sub } : {}) });
  return server;
}
