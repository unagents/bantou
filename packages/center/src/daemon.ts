import { createCatalogSyncTrigger, checkCenterUpdated } from "./catalog-sync-check.js";
import { hostname } from "node:os";
import { routeHookEvents } from "./conversation/hook-routing.js";
import { createNamedAgentStore } from "./named-agents.js";
import { createAgentDeleteHandover } from "./agent-delete-handover.js";
import { createHandoverPort } from "./handover-port.js";
import { restoreOnStart } from "./startup-restore.js";
import { migrateAgentsV2, fillDefaultModels, codexExecutableExists } from "./agents-migrate.js";
import { bootstrapPluginCatalog, type PluginCatalogHandle } from "./plugin-catalog-bootstrap.js";
import { createPluginCatalogAdmin } from "./plugin-catalog-admin.js";
import { startPluginUpdater, type PluginUpdater } from "./plugin-catalog-update.js";
import { createCenterPluginDistribution, type CenterPluginDistribution, type CenterPluginReady } from "./plugin-catalog-distribution.js";
import { createCenterKurocoPort } from "./kuroco-port.js";
import { configureKurocoSdk, createKurocoAgentPlacer, placeReadyKurocoArtifact } from "@agent-hand/bantou-agent-bridge/kuroco";
import { centerKurocoSdkPolicy } from "./kuroco-sdk.js";
import { OFFICIAL_PLUGIN_DECLARATIONS } from "./official-plugin-declarations.js";
import { catalogFor, selectionSourceOf, setClaudeCatalogSource } from "./agent-catalogs.js";
import { settingsHasToken } from "./agent-home-switch.js";
import { createTrustStore } from "./conversation/launch-gate.js";
import { createAgentLoginManager } from "./agent-login.js";
import { createAgentCredential } from "./agent-credential.js";
import { createAgentAuthState } from "./agent-auth.js";
import { createBufferBudget } from "./conversation/buffer-budget.js";
import { createConversationNotice } from "./conversation-notice.js";
import { createConversationHub } from "./conversation/conversation-hub.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_PORT, type CliArgs } from "./args.js";
import { createClientKeys, createRangeCheck, ensureInternalToken } from "./client-keys.js";
import { assertPortFree, PortInUseError, portInUseMessage } from "./port-check.js";
import { findExecutable, isClaudeKind, resolveClaude, setClaudeCheck, claudeExecutableProblem, disableLoginShellDiscovery } from "./agents/registry.js";
import { resolveSessionPath } from "./path-env.js";
import { createCenterUpdate, workingSessionsOf } from "./center-update.js";
import { centerName } from "./center-name.js";
import { loadConfig, MIN_TOKEN_LEN } from "./config.js";
import { centerHostOf, coordinatorEntry, ensureCoordinatorState, startCoordinatorChild, type CoordinatorChild, type CoordinatorMcpState } from "./coordinator-mcp.js";
import { SESSION_MCP_PATH, startHttpServer, type HttpHandle } from "./http.js";
import { createConnectionsStore } from "./mcp-connections.js";
import { createSecretsStore } from "./mcp-secrets.js";
import { existsSync, renameSync } from "node:fs";
import { createMcpSource } from "./mcp-source.js";
import { applyOpenspec, launchSchemaOf, schemaSourceFromFile } from "./schema-server.js";
import { buildSessionMcp } from "./mcp-session.js";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { log, setLogFile } from "./log.js";
import { watchParent } from "./parent-watch.js";
import { assertServiceInvocation, sessionPathFor, shouldWatchParent } from "./service-mode.js";
import { acquireStateLock, type StateLock } from "./state-lock.js";
import { createRemoteManager } from "./remotes.js";
import { createRemoteAgents } from "./remote-agents.js";
import { createWorkerTracker, workerTokenOf, workerWsUrl } from "./worker-ws.js";
import { centerEndpointOf } from "./center-endpoint.js";
import { createReferencePlugins, REFERENCE_PLUGINS_DIR } from "./agents/registry.js";
import { createRemoteControlSupervisor } from "./remote-control.js";
import { createContextUsageTracker } from "./context-usage.js";
import { createClaudeUsageSource } from "./agents/registry.js";
import { createLoginFlow } from "./login.js";
import { createSessionManager } from "./sessions.js";
import { createMemoryFile } from "./memory-settings.js";
import { takeLauncherKey } from "./launcher.js";
import { backupFileOnce, createJsonListStore, createJsonObjectStore } from "./store.js";
import { wordingFor } from "./agents/registry.js";
import { applicableParts, buildSystemInstructions, partLabel } from "./system-instructions.js";
import { createCenterServer, createSessionMcpServer } from "./server.js";
import { appVersion, packageVersion, UNKNOWN_VERSION } from "./version.js";
import { createCore } from "./core.js";
import { createInputLock } from "./input-lock.js";
import { createStartupInput, startupStallReason } from "./startup-input.js";
import { createEventHub } from "./events.js";
import { createSessionTokens } from "./session-auth.js";
import { createGraphqlHandler } from "./graphql/server.js";
import { coalesceBySession, listSessionChangesWithStatus } from "./session-changes.js";
import { readRequestArtifact } from "./request-artifact.js";
import { deleteRequest } from "./request-delete.js";
import { readRequestDetail } from "./request-detail.js";
import { wireContextUsage } from "./usage-wiring.js";
import { createSessionActivityTracker, publishLastMessage } from "./session-activity.js";
import { createAgentEventHub } from "./agents/events-hub.js";
import { eventsFromHook } from "./agents/registry.js";
import { resolvePairServerVersion } from "./pair.js";
import { createCatalogSync, registeredServers } from "./catalog-sync.js";
import { createServerLink } from "./server-link.js";
import { createUnreadHandoff, wireReadyHandoff } from "./unread-handoff.js";
import { adoptAwakeSpools, adoptOrphanChild, createProcessStandInClient, spoolDrop, spoolMove, standInSpoolDir } from "./stand-in.js";
import { createSleepGate, sleepMessageText } from "./sleep-gate.js";
import { createStandInBridge, wakeOnHeldPolicy } from "./stand-in-bridge.js";
import { createNoticeStore } from "./notice-store.js";
import { createResessioner } from "./resession.js";
import { createRestartChecker } from "./restart-check.js";
import { createCenterMemoryEvents } from "./memory-events.js";
import { expandEnvRefs } from "./mcp-server-def.js";
import { createApprovals } from "./approvals.js";
import { createApprovalNotifier } from "./approval-notify.js";
import { capSessionName } from "./session-name.js";
import { launchWorkerArgsOf } from "./worker-args.js";
import { mainOf } from "./temp/types.js";
import { removeTempClaudeFiles } from "./temp/temp-files.js";
import { sweepTempTmpDirs } from "./temp/temp-sandbox.js";
import { fileTraceStore, reapStaleTemps } from "./temp/temp-registry.js";
import { psInspect, psSignal } from "./temp/temp-ps.js";
import { handleGate } from "./temp/tool-gate.js";

/** 終わる時に、未保存の記録（会話の id 等）を待つ上限。 */
const PERSIST_FLUSH_MS = 2000;
/** 強制終了の猶予に足す余裕（stop は SIGTERM 待ち stopGraceMs の後、SIGKILL 待ちで最大 5 秒）。 */
const HARD_EXIT_MARGIN_MS = 5_000;

/**
 * 起動して常駐する。SIGTERM / SIGINT で後始末して exit 0。
 * stdio では stdin EOF / 切断でも終了する。http は stdin を見ない。
 * 通常の http sidecar は親の死亡で終了するが、--service は親を監視しない。
 */
export async function runDaemon(args: CliArgs): Promise<void> {
  // 設定・状態・ログを読むより前にサービスの実行条件を確認する。
  assertServiceInvocation(args, { uid: process.getuid?.(), euid: process.geteuid?.(), home: process.env.HOME, path: process.env.PATH });
  if (args.service === true) disableLoginShellDiscovery();
  // center を起動した所の鍵（desktop が sidecar に渡す。launcher.ts）。最初に読んで自分の env から消す
  // （login shell・claude の解決・session など、この後に起動するどの子 process にも渡さない。remote-control.ts でも消す）
  const launcherKey = takeLauncherKey();
  const configPath = args.config;
  const config = await loadConfig(configPath, log);
  // 待受 port: `--port`（test・開発・今の desktop の起動）が無ければ config の port（既定 7910）。別の port には逃げない。
  // 使用中なら、log dir・state・session・孤児 process・messenger に触れる前に、理由つきで終わる（2 つ目の center が何にも触らない）
  const listenPort = args.port ?? config.port ?? DEFAULT_PORT;
  if (args.transport === "http") await assertPortFree(listenPort, args.bind);
  // 同じ state（config の親）は port が違っても同時に使えない。ログ・state の作成・子・broker より前に取る。失敗しても中身は消さない。
  const stateDir = dirname(resolve(configPath));
  const stateLock: StateLock = acquireStateLock(stateDir);
  log(`起動: app の版 ${appVersion() ?? UNKNOWN_VERSION}（center の package ${packageVersion()}）`);
  if (config.conversationView === false) log("conversationView=false は 0.1.102 から効かない。全 session は会話の表示");
  log(
    `設定読込: ${configPath} (projects=${config.projects.length} servers=${config.servers.length} logDir=${config.logDir})`,
  );
  if (config.projects.length === 0) {
    log(`remote-control は起動しない: projects が 0 件 (${configPath})`);
  } else if (!config.projects.some((p) => p.autostart)) {
    log(`remote-control は自動起動しない: autostart の project が 0 件 (projects=${config.projects.length}, ${configPath})`);
  }
  try {
    await mkdir(config.logDir, { recursive: true });
    setLogFile(join(config.logDir, "center.log"));
  } catch (e) {
    log(`center.log を開けない（stderr のみ）: ${e instanceof Error ? e.message : String(e)}`);
  }
  // GUI 起動（macOS の bantou.app の sidecar）は PATH が最小。center 自身と、子（session・MCP の npx 等）が継承する PATH をここで補う
  // サービスでは login shell を呼ばず、launchd が明示した PATH だけを使う。
  process.env.PATH = await sessionPathFor(args, { env: process.env, resolve: () => resolveSessionPath(log) });
  const claude = await resolveClaude(config.remoteControl.claude, log);
  // 行ごとの解決: 起動のたびに探す。見つかった結果（PATH 任せ以外）だけ覚える。見つからなければ、次の起動で探し直す（後から入れても center の起こし直しは要らない）
  let claudeFound: Awaited<ReturnType<typeof resolveClaude>> | undefined = claude.source === "PATH" ? undefined : claude;
  const claudeNow = async () => {
    if (claudeFound) return claudeFound;
    const r = await resolveClaude(config.remoteControl.claude, log);
    if (r.source !== "PATH") claudeFound = r;
    return r;
  };
  // listAgents の claude: 実行 file が無ければ available: false（起動のたびに探し直すので、後から入れれば使える）
  setClaudeCheck(() => claudeExecutableProblem((claudeFound ?? claude).path));
  // モデルの一覧の取り直し（#160）に、今の実行 file を渡す（使えない時は null = 取らない）
  setClaudeCatalogSource(() => (claudeExecutableProblem((claudeFound ?? claude).path) ? null : (claudeFound ?? claude).path));
  // 起動直後の利用者の入力の停止（center の memory だけ）。events は後で作るので、呼ばれる時に参照する
  const inputLock = createInputLock({ log, onChange: (name) => events.publish({ reason: "changed", name }), onUnlocked: (name, reason) => startupInput.onUnlocked(name, reason) });
  // 起動の指示（引数で渡す）を渡し終えたかの受け手。結果は supervisor が決める（startup-input.ts）
  const startupInput = createStartupInput({ lock: inputLock, log });
  const core = createCore({ inputLocked: inputLock.isLocked, activityOf: (name) => infoOf(name)?.activity ?? "unknown" });
  const sessionTokens = createSessionTokens();
  let httpPort: number | null = null;
  const schemaOf = () => launchSchemaOf({ bind: args.bind, ...(config.publicHost ? { publicHost: config.publicHost } : {}), port: httpPort });
  // 統括の道具を出す独立した MCP の server（coordinator-mcp.ts。http で待ち受ける時だけ center が子として起動する）の port と key
  let coordState: CoordinatorMcpState | null = null;
  let coordChild: CoordinatorChild | null = null;
  // session（master-cap）から center の MCP へ戻る URL。http で待ち受けていなければ null（--mcp-config を付けない）
  const sessionMcpUrl = (): string | null => {
    if (httpPort === null) return null;
    return `http://${centerHostOf(args.bind)}:${httpPort}${SESSION_MCP_PATH}`;
  };
  // session の増減・認証状態の変化を desktop へ知らせる（GET /events）
  const events = createEventHub();
  // 旧設定の外部記憶の file（memory-settings.json。起動時に普通の設定の memory へ移す）
  const memoryFile = createMemoryFile(dirname(resolve(configPath)), log);
  // 追加の MCP の server は普通の設定（center-settings.json と session の settings の mcpServers）に書く。書けるのは center を起動した所の画面と設定 file の直接の編集。
  // connections は旧設定 mcp-connections.json（M1 の CLI）の移行元。鍵は旧来の鍵の file（CLI が書く）
  const connections = createConnectionsStore(dirname(resolve(configPath)), log);
  const mcpSecrets = createSecretsStore(dirname(resolve(configPath)), log);
  const supervisor = createRemoteControlSupervisor({
    // 外部記憶は普通の設定（center-settings.json / sessions.json の memory）。sessions は supervisor の後に作るので、呼ばれる時に参照する
    memoryOf: (name) => sessions.memoryOf(name),
    mcpOf: (name, mcpUrl) => {
      const { data, problems } = sessions.mcpConnections();
      if (problems.length) log(`MCP の接続の設定に不正な項目がある（捨てた。名前だけ）: ${problems.join(", ")}`);
      const mcp = buildSessionMcp(data, mcpSecrets, name, coordState);
      // center 共通の設定 openspecUrl があれば、openspec-mcp を接続 URL の query schemaSource 付きで自動で足す（master-cap・統括の session とも）
      const openspecUrl = sessions.getCenterSettings().settings.openspecUrl;
      applyOpenspec(mcp, {
        openspecUrl: typeof openspecUrl === "string" ? openspecUrl : undefined,
        schema: schemaOf(),
      });
      return mcp;
    },
    // sessions は supervisor の後に作るので、呼ばれる時に参照する
    serversOf: (name) => sessions.serversOf(name),
    // 文面は session のエージェントの語で組み立てる（sessions は後で作るので、呼ばれる時に参照する）
    systemInstructions: { build: (ctx) => buildSystemInstructions({ ...ctx, wording: wordingFor(sessions.list().find((x) => x.name === ctx.session)?.agent) }), labels: (ctx) => applicableParts({ ...ctx, wording: wordingFor(sessions.list().find((x) => x.name === ctx.session)?.agent) }).map(partLabel) },
    config,
    configPath,
    log,
    claude,
    resolveClaude: claudeNow,
    wrapper: { core, tokens: sessionTokens, mcpUrl: sessionMcpUrl },
    referencePlugins: createReferencePlugins(join(dirname(resolve(configPath)), REFERENCE_PLUGINS_DIR), log),
    onAuthChange: (name) => events.publish({ reason: "changed", name }),
    onStartupStallChange: (name) => events.publish({ reason: "activity", name }),
    // starting → connected・異常終了・起こし直しの予約・遠隔の URL（値が変わった時だけ。画面は取り直して作業状態の印を出す）
    onStateChange: (name) => events.publish({ reason: "changed", name }),
    onAgentEvents: (name, evs) => agentEvents.publish(name, evs),
    inputLock,
    onPromptOutcome: (name, outcome) => startupInput.finish(name, outcome),
  });
  const login = createLoginFlow({ supervisor, core, log });
  // center の名前（bantou-center-<key>）。機械の ID を読めなければ起動しない。同じ名前が既に在って登録に失敗した時も起動しない（別の名前にしない）
  const name = centerName();
  log(`center の名前: ${name}`);
  const pairServer = resolvePairServerVersion({ warn: log });
  const link = createServerLink({ name, log, ...(pairServer !== undefined ? { bridgeVersion: pairServer } : {}), ...(config.brokerUrl ? { brokerUrl: config.brokerUrl } : {}) });
  // broker に届かない時は起動を止めず、30 秒ごとに繋ぎ直す（同じ名前の error だけ起動しない）
  await link.connectKeeping();
  // 移行の橋: protocol 1.x の server に update_server を 1 回だけ送る（返事は待たない。以後は server_list を見るたび）
  void link.bridgeLegacy();
  // worker の ws（最後の書き込みの時刻から running / 止まっている を出す）。口は http で待ち受ける時だけ
  const tracker = createWorkerTracker();
  // session / remote の保存先は config と同じ dir（config の projects には書かない）。排他取得時に確定済み。
  /** 身代わりの子が受けた message の控え（peer 名ごとの dir）。 */
  const standInSpoolRoot = join(stateDir, "stand-in-spool");
  const agentEvents = createAgentEventHub();
  // 会話の表示（stream）の session か（B16。AgentEvent は橋から来るので、hooks・statusLine・transcript からは流さない）。sessions は下で作る
  const isConversationSession = (name: string): boolean => sessions.conversationOf?.(name) !== undefined;
  // 使用量は正規化 event の usage で受ける（本体は元の形を知らない）。claude の元（statusLine と記録）は部品が読む。配線は usage-wiring.ts
  const { contextUsage, claudeUsage } = wireContextUsage({
    agentEvents,
    list: () => sessions.list(),
    publishContext: (name) => events.publish({ reason: "context", name }),
    // 会話の session は橋の usage だけ（B16。transcript の末尾を読まない。sessions は下で作る。呼ばれるのは作られた後）
    bridged: (name) => isConversationSession(name),
    ...(config.remoteControl.model ? { model: config.remoteControl.model } : {}),
    log,
  });
  // 承認の台帳（状態 dir の approvals.jsonl。追記だけ。再起動をまたいで残る）。知らせは link の準備ができてから使う（呼ばれる時に参照する）
  // 名前つきの agent（agents.json）。使う session は session の記録（sessions.json・agent-sessions.json）の agentId から引く
  // （sessions は下で作る。呼ばれるのは作られた後）
  const namedAgentSessions = (id: string): string[] => sessions.sessionsUsingAgent(id);
  // 外す時は置き場を消す前に、置き場の env で logout を流す（L7。agentLogin は下で作る。呼ばれるのは作られた後）
  // agents.json を version 2 にする（前からの環境だけ。冪等。失敗しても center は起動する）
  try { migrateAgentsV2({ dir: stateDir, codexExecutableOk: () => codexExecutableExists(), log }); } catch (e) { log(`agents.json の移行に失敗: ${e instanceof Error ? e.message : String(e)}`); }
  // 行の defaultModelId を埋める（欠けた行だけ・冪等）。落ちても center は起動する（行は「モデル未定」のまま）
  try { fillDefaultModels({ dir: stateDir, catalogOf: catalogFor, currentModel: config.remoteControl.model ?? null, log }); } catch (e) { log(`defaultModelId の移行に失敗（モデル未定のまま）: ${e instanceof Error ? e.message : String(e)}`); }
  // 実行カタログ（初回だけ公式を登録。取得・配置は待たずに非同期。失敗は「未導入」と再試行。落ちても center は起動する）
  let pluginCatalog: PluginCatalogHandle | null = null;
  let pluginDistribution: CenterPluginDistribution | null = null;
  let pluginUpdater: PluginUpdater | null = null;
  // 準備が ready になった、この host で動く成果物を SDK の台帳へ配置する（#82）。SDK の設定が通った時だけ（未設定のまま既定の置き場へ置かない）。失敗は記録だけ。
  let kurocoSdkReady = false;
  const kurocoPlacer = createKurocoAgentPlacer();
  const placeKurocoAgents = ({ plugin, artifact }: CenterPluginReady): void => {
    if (!kurocoSdkReady) { log(`${plugin.pluginId}@${plugin.pluginVersion} を SDK へ配置しない（SDK が未設定）`); return; }
    void placeReadyKurocoArtifact({ pluginId: plugin.pluginId, pluginVersion: plugin.pluginVersion, sourceUrl: plugin.source.url, archive: artifact.artifactId, sha256: artifact.sha256 }, kurocoPlacer.place, log);
  };
  try {
    pluginDistribution = createCenterPluginDistribution({ kuroco: createCenterKurocoPort({ storeDir: join(stateDir, "kuroco"), catalogSources: () => pluginCatalog?.store?.snapshot().plugins.map((p) => p.source) ?? [], log }), log, onReady: placeKurocoAgents });
    pluginCatalog = bootstrapPluginCatalog({ file: join(stateDir, "agent-plugin-catalog.json"), declarations: OFFICIAL_PLUGIN_DECLARATIONS, prepare: (p) => pluginDistribution!.prepare(p), log });
    for (const p of pluginCatalog.store?.snapshot().plugins ?? []) if (p.enabled && !OFFICIAL_PLUGIN_DECLARATIONS.some((d) => d.pluginId === p.pluginId)) pluginDistribution.ensure(p);
    // 新しい安定版の定期の検知と採用（起動は待たない。公式も追加も enabled の全項目）
    if (pluginCatalog.store) pluginUpdater = startPluginUpdater({ store: pluginCatalog.store, distribution: pluginDistribution, log });
  } catch (e) { log(`実行カタログを開けない: ${e instanceof Error ? e.message : String(e)}`); }
  // Kuroco の利用側の入口（SDK）へ、この Center の置き場と許す配布元を設定する（#82）。設定だけで、通信も dir の作成もしない。落ちても center は起動する
  try { configureKurocoSdk(centerKurocoSdkPolicy({ stateDir, catalogSources: () => pluginCatalog?.store?.snapshot().plugins.map((p) => p.source) ?? [], log })); kurocoSdkReady = true; } catch (e) { log(`kuroco の SDK を設定できない: ${e instanceof Error ? e.message : String(e)}`); }
  const trustStore = createTrustStore(join(stateDir, "conversation-trust.json"));
  // 削除の引き継ぎ（定義の削除と session の記録の更新を、journal を通る 1 つの手順で行う。sessions・agentLogin は下で作る）
  const agentHandover = createAgentDeleteHandover({
    dir: stateDir,
    log,
    isRunning: (name) => sessions.inUse(name),
    beforeRemoveHome: async (a, home) => { await agentLogin.logoutForRemoval(a as never, home); },
    modelValueOf: (kind, id) => { try { return selectionSourceOf(kind)?.catalog?.models?.find((m: { id: string; value?: string }) => m.id === id)?.value; } catch { return undefined; } },
  });
  let handoverBlocked: string | null = null;
  const namedAgents = createNamedAgentStore({
    dir: stateDir,
    handover: createHandoverPort(agentHandover, () => sessions, () => handoverBlocked),
    catalogOf: selectionSourceOf,
    sessionsUsing: namedAgentSessions,
    beforeRemoveHome: async (a, home) => { await agentLogin.logoutForRemoval(a, home); },
    log,
  });
  namedAgents.sweepEmptyHomes();
  // 名前つきの agent の login（path の無い agent は session の起動と同じ探し方。codex は最初に使う時に探す）
  const defaultExes = new Map<string, Promise<string>>();
  /** path の無い agent の実行 file。claude は今の探し方、他の部品は最初に使う時に探して覚える（見つからなかった時は覚えない）。 */
  const defaultExecutableOf = (kind: string): Promise<string> => {
    if (isClaudeKind(kind)) return claudeNow().then((r) => r.path);
    let p = defaultExes.get(kind);
    if (!p) {
      const found = findExecutable(kind, log).then((x) => { if (x === kind && defaultExes.get(kind) === found) defaultExes.delete(kind); return x; });
      p = found;
      defaultExes.set(kind, p);
    }
    return p;
  };
  const agentLogin = createAgentLoginManager({
    store: namedAgents,
    dir: stateDir,
    runningSessions: (id) => sessions.list().filter((x) => x.agentId === id && x.state !== "stopped").map((x) => x.name),
    onSwitched: (id) => { agentAuth.clearAuthFailed(id, "login", true); agentAuth.notify(id); },
    trust: { store: trustStore, dirsOf: (id) => sessions.launchDirsUsingAgent(id) },
    defaultExecutable: (kind) => {
      return defaultExecutableOf(kind);
    },
  });
  // login の状態の導出・確かめ・失敗の印（A.7）。会話の event は hub の observe から入る（sessions は後で作る。呼ばれるのは作られた後）
  const agentAuth = createAgentAuthState({
    dir: stateDir,
    listIds: async () => (await namedAgents.list()).map((a) => a.id),
    probe: (id) => agentLogin.probeAgentLogin(id),
    loginActive: (id) => agentLogin.hasActiveAttempt(id),
    pastedToken: (id) => settingsHasToken(join(stateDir, "agent-homes", id)),
    onLoginEnd: (fn) => { agentLogin.onAttemptEnd((id, state) => fn(id, state === "succeeded")); },
    agentIdOf: (session) => { const main = mainOf(session) ?? session; return sessions.list().find((x) => x.name === main)?.agentId; },
    log,
  });
  const agentCredential = createAgentCredential({
    store: namedAgents,
    dir: stateDir,
    agentLogin,
    agentAuth,
    trust: { store: trustStore, dirsOf: (id) => sessions.launchDirsUsingAgent(id) },
    runningSessions: (id) => sessions.list().filter((x) => x.agentId === id && x.state !== "stopped").map((x) => x.name),
    defaultExecutable: (kind) => {
      return defaultExecutableOf(kind);
    },
  });
  const convBudget = createBufferBudget();
  const convHub = createConversationHub({ budget: convBudget, observe: (session, e) => agentAuth.observe(session, e as { kind: string; at: number; code?: string; result?: string }) });
  const approvals = await createApprovals(join(stateDir, "approvals.jsonl"), log);
  let approvalNotifier: ReturnType<typeof createApprovalNotifier> | undefined;
  const activityTracker = createSessionActivityTracker();
  // resession は後で作る。確認の入力は、リセッション待ちの時は送らない（呼ばれるのは hook の時なので、その時には作られている）
  const resessionPending = (name: string): boolean => resession.pending(name);
  const restartCheck = createRestartChecker({
    resessionPending,
    log,
    suffix: (name) => approvalNotifier?.suffixFor(name),
    // 知らせを center が受ける部品（stand-in）には「未読を読む」を頼まない（読む道具が無い）
    messenger: (name) => infoOf(name)?.capabilities?.messenger,
  });
  // 止める直前の未読の引き取りと受け渡し（gate は sessions の後に作るので、呼ばれる時に参照する）
  // 読むのは、この host で、その session の作業 dir から登録した claude の物だけ（同じ broker の別の host・関係ない同じ名前の登録を読まない）
  const handoff = createUnreadHandoff({
    link,
    gate: () => sleepGate,
    peerName: capSessionName,
    ownerOf: (name) => {
      const s = sessions.list().find((x) => x.name === name);
      return s?.path ? { hostname: hostname(), cwd: s.path } : undefined;
    },
  });
  // 一時チャットの記録（孤児掃除の手がかり）。center の起動時に、前の center が残した claude を、記録と照らして止める
  const tempTrace = fileTraceStore(join(stateDir, "temp-procs.json"));
  await reapStaleTemps({
    trace: tempTrace,
    inspect: psInspect,
    signal: psSignal,
    // 記録に在る id の残り物だけ消す（孤児の掃除）
    cleanup: ({ claudeSessionId }) => void removeTempClaudeFiles(claudeSessionId),
    clock: { now: () => Date.now(), setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); } },
    log,
  }).then((r) => { if (r.killed > 0 || r.skipped > 0) log(`一時チャットの孤児を掃除: 止めた ${r.killed} / 触らない ${r.skipped}`); }).catch((e) => log(`一時チャットの孤児掃除に失敗: ${(e as Error).message}`));
  sweepTempTmpDirs(stateDir); // 前の center が残した一時チャットの TMPDIR
  const sessions = createSessionManager({
    handover: agentHandover,
    tempTrace,
    tempStateDir: stateDir,
    tempGateUrl: () => (httpPort === null ? undefined : `http://${centerHostOf(args.bind)}:${httpPort}/temp-gate`),
    // 起動前の関門（B21）の信頼の記録
    conversation: { trustStore, budget: convBudget, hub: convHub },
    // 会話の表示の session（stream）の AgentEvent を今の購読者へ（B15。conversationView が false なら来ない）
    onConversationAgentEvents: (name, evs) => agentEvents.publish(name, evs),
    namedLaunch: (agentId) => namedAgents.launchFor(agentId) ?? undefined,
    namedAgentInfo: (agentId) => namedAgents.getSync(agentId),
    pickAgent: (rec) => namedAgents.pickFor(rec),
    onStopping: (name, stopping) => standIn.delivery.setStopping(name, stopping),
    config,
    events,
    onDeleted: (name) => {
      resession.forget(name);
      // 身代わりの控えも消す（作る前の呼び出しでは、同じ名前の前の session の残りを消す）
      spoolDrop(standInSpoolDir(standInSpoolRoot, capSessionName(name)));
      return approvals.sessionRemoved(name);
    },
    onRenamed: async (from, to) => {
      // 身代わりの控えを新しい名前へ移す
      spoolMove(standInSpoolDir(standInSpoolRoot, capSessionName(from)), standInSpoolDir(standInSpoolRoot, capSessionName(to)), log);
      // 古い名前の依頼・申告の印は、改名で止めた session のもの。残すと、その名前を使う次の session が「途中」と断られ続ける
      resession.forget(from);
      await standIn.onRenamed(from, to);
      return approvals.sessionRenamed(from, to);
    },
    // 起動の指示（引数で渡す）と入力の停止。app 再起動後の状況確認は restore() が起こす時の指示（設計は docs/design/app-restart-check.md）
    startup: startupInput,
    restoreStartup: (name) => restartCheck.prepare(name),
    inputLocked: inputLock.isLocked,
    activity: (name, startedAt, running) => activityTracker.get(name, startedAt, running),
    remote: (name) => remotes.summary(name),
    contextUsage: (name, now) => contextUsage.get(name, now),
    onUsageEpoch: (name) => contextUsage.bump(name),
    supervisor,
    store: createJsonListStore(join(stateDir, "sessions.json"), log),
    // claude 以外の session の置き場（前の版の center は読まない file。理由は sessions.ts の SavedSession.agent）
    agentStore: createJsonListStore(join(stateDir, "agent-sessions.json"), log),
    centerStore: createJsonObjectStore(join(stateDir, "center-settings.json"), log),
    memoryFile,
    // 旧設定 mcp-connections.json（M1 の CLI が書いた物）は起動時に普通の設定へ移し、移せたら .migrated に退ける
    // 追加の MCP の接続は設定 file を直接読む（運用者の書き換えが再起動なしで効く。読めなければ割り当て無し）
    // 旧設定の接続（builtin・auth.env）を普通の書き方へ移す材料。統括の server が無い時（stdio）は統括の項目は移せない（log に出る）
    legacyMcp: { coordinatorEntry: () => (coordState ? { ...coordinatorEntry(coordState) } : null), env: () => process.env },
    mcpSource: createMcpSource(join(stateDir, "center-settings.json"), [join(stateDir, "sessions.json"), join(stateDir, "agent-sessions.json")], log),
    legacyConnections: {
      load: () => ({ ...connections.file.load(), exists: existsSync(connections.file.path) }),
      retire: () => renameSync(connections.file.path, `${connections.file.path}.migrated`),
    },
    // remotes は sessions の後に作るので、呼ばれる時に参照する
    renameRemoteSession: (oldName, newName) => remotes.renameSession(oldName, newName),
    remoteNameConflict: (name, mode, oldName) => remotes.conflictsWith(name, mode, oldName),
    // 範囲の変更を master-cap へ知らせる（完了通知と同じ messenger の message。pull）
    notifyServersChanged: (name, text) => link.notifyPeer(capSessionName(name), text),
    // スリープの出入りで messenger の身代わり peer を置く・外す（gate は sessions の後に作るので、呼ばれる時に参照する）
    // 受け口の無いエージェント（stand-in）の session は、起きている間も身代わりが受ける（persistent）。claude は今のまま
    onSleepChange: (name, sleeping) => standIn.onSleepChange(name, sleeping),
    // 止めた claude の古い登録が broker から消えたか（sleep・restartFresh の後、身代わり・新しい claude の登録の前に待つ）
    peerPresent: (name) => link.hasPeer(capSessionName(name)),
    // 止める直前の未読を引き取って file に残し、止めた後に次の claude へ渡す（broker は登録が外れると未確認の message を消す）
    // 渡す先の名前の印も止める前に控える（restartFresh は同じ名前。止めた claude の古い登録へ送って消さない）
    prepareTake: (name, to) => handoff.prepareTake(name, to),
    takeUnread: (name, to, ctx) => handoff.takeUnread(name, to, ctx),
    deliverKept: (to, taken) => handoff.deliverKept(to, taken),
    undoTaken: (to, taken) => handoff.undoTaken(to, taken),
    // 引継ぎつきの眠りを新しい会話で起こす時: 引継ぎを取り出して起動の指示にする。resession は後で作るので、呼ばれる時に参照する
    wakeStartup: (name, handoff) => resession.prepareWake(name, handoff),
    // agent が引継ぎを書けない時の代替（center が会話の履歴から作る）。resession は後で作るので、呼ばれる時に参照する
    fallbackHandoff: (name, reason) => resession.makeFallbackHandoff(name, reason),
    // model の入れ替えの起こし直しで、スリープ・リセッションの途中・起動の確認の画面を切らない（R20 M-a）
    resessionPending,
    startupPending: (name) => startupInput.pending(name),
    log,
  });
  // スリープ中の session 宛の message で、その session を起こす（身代わり peer。link は messenger の broker 1 つに繋がる）
  const sleepStore = createNoticeStore(join(stateDir, "pending-sleep-messages"), log);
  const sleepGate = createSleepGate({
    // 起動の後、restoreStored が終わるまで「復元の前」（準備完了は覚えて後で処理し、書き込みは file の今の中身を先に合わせる）
    restoring: true,
    clientFactory: (peerName) =>
      createProcessStandInClient(peerName, log, { ...(config.brokerUrl ? { brokerUrl: config.brokerUrl } : {}), spoolDir: standInSpoolDir(standInSpoolRoot, peerName) }),
    wake: (name) => sessions.wake(name),
    deliver: (name, text, mark) => link.notifyPeer(capSessionName(name), text, { mark }),
    peerMark: (name) => link.peerMarkOf(capSessionName(name)),
    isSleeping: (name) => sessions.list().some((s) => s.name === name && s.sleeping),
    // 起きている間の message は預かり、会話へ入れる（stand-in の session だけ。登録は persistent の時だけ）
    deliverAwake: (name, m) => standIn.deliverAwake(name, m),
    peerName: capSessionName,
    // 転送の送り手（center 自身の peer）。身代わりに戻った自分の転送だけを捨てる
    self: () => ({ name: link.name }),
    store: sleepStore,
    keepUnknown: () => sessions.recordsProblem() !== null,
    sessionNames: () => {
      try {
        return sessions.list().map((s) => s.name);
      } catch {
        return undefined;
      }
    },
    log,
  });
  const convNotice = createConversationNotice({
    isConversation: isConversationSession,
    supervisorOf: (name) => sessions.conversationOf?.(name)?.supervisor,
    send: (name, text) => sessions.conversationSend?.(name, text),
    eventsOf: (name) => sessions.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events,
    hasNoticePath: (name) => supervisor.hasNoticePath?.(name),
  });
  const infoOf = (name: string) => sessions.list().find((s) => s.name === name);
  const standIn = createStandInBridge({
    gate: { sync: (n, sl, o) => sleepGate.sync(n, sl, o), drop: (n, to) => sleepGate.drop(n, to) },
    isStandIn: (name) => infoOf(name)?.capabilities?.messenger === "stand-in",
    isSleeping: (name) => infoOf(name)?.sleeping === true,
    stateOf: (name) => convNotice.stateOf(name, infoOf(name)?.activity),
    enqueue: async (name, text, state, o) => {
      // 会話の道の session は端末の受け口が無い。発言（supervisor の send）として渡す
      if (isConversationSession(name)) return convNotice.enqueue(name, text);
      const pre = await sessions.beforeSend(name);
      if (!pre.ok) return { queued: false, reason: pre.reason };
      return supervisor.enqueueNotice(name, text, state, o);
    },
    probe: (name) => (isConversationSession(name) ? convNotice.probe(name) : supervisor.noticeProbe(name)),
    // 発言で渡した物は、会話の記録に載った物として扱う（端末の記録は無い）
    wake: (name) => sessions.wake(name),
    wakeOnHeld: (name) => convNotice.wakeOnHeld(name),
    store: createNoticeStore(join(stateDir, "pending-notices"), log),
    keepUnknown: () => sessions.recordsProblem() !== null,
    sessionNames: () => {
      try {
        return sessions.list().map((s) => s.name);
      } catch {
        return undefined;
      }
    },
    startupPending: (name) => startupInput.pending(name),
    alreadyDelivered: (name, text, conv, since, sentAt) => isConversationSession(name) ? convNotice.alreadyDelivered(name, text, conv, since, sentAt) : supervisor.hasNotice(name, text, conv, since, sentAt),
    countDelivered: (name, text, conv) => supervisor.beginNotice(name, text, conv),
    pastDelivered: (name, text, conv, sentAt, stoppedAt) => supervisor.pastNotice(name, text, conv, sentAt, stoppedAt),
    log,
  });
  events.subscribe((ev) => standIn.onSessionEvent(ev));
  // 外部記憶への書き込み（設定がある session だけ。非同期キュー。失敗しても session・hook・remote は止まらない）
  const memoryEvents = createCenterMemoryEvents({ memoryOf: (name) => sessions.memoryOf(name), log });
  // リセッション（引継ぎを残して新しい会話で起動し直す。設計は docs/design/resession.md）
  const resession = createResessioner({
    info: (name) => sessions.list().find((x) => x.name === name),
    stallReason: (name) => startupStallReason(supervisor.status(name).startupStall),
    restartFresh: (name, startup) => sessions.restartFresh(name, startup),
    // スリープ: 引継ぎを受けた後に会話を止める（新しい会話は起動しない）。ref 無しは引継ぎの無い眠り
    sleepNow: (name, ref) => sessions.sleep(name, ref ? { handoff: ref } : undefined),
    afterWakeDelivered: (name, id) => sessions.clearSleepHandoff(name, id),
    saveToMemory: (name, h) => memoryEvents.handoff(name, h),
    readFromMemory: (name, id) => memoryEvents.readHandoff(name, id),
    // 取り出せなかった理由の文から除く値: 外部記憶の url と、header の値（展開前・展開後。token は Authorization の中）
    secretsOf: (name) => {
      const d = sessions.memoryOf(name);
      const vals = [typeof d?.url === "string" ? d.url : "", ...Object.values((d?.headers as Record<string, unknown> | undefined) ?? {}).flatMap((v) => (typeof v === "string" ? [v, expandEnvRefs(v)] : []))];
      return vals.filter((v) => v.length >= 4);
    },
    core,
    startupPending: (name) => startupInput.pending(name),
    ready: () => sessions.whenLoaded(),
    onStopping: (name, stopping) => standIn.delivery.setStopping(name, stopping),
    notify: (name, text, o) => standIn.notify(name, text, { transient: true, ...o }),
    dropNotice: (name) => standIn.dropTransient(name),
    notifySleepFailed: (name, detail) => events.publish({ reason: "sleepFailed", name, detail }),
    firstInputSuffix: (name) => approvalNotifier?.suffixFor(name),
    // B12: 会話の session の起動の指示は最初の発言（引数の上限で引継ぎを切らない）
    conversation: (name) => sessions.isConversationSession?.(name) === true,
    // B13: 会話の session のスリープの依頼は supervisor の発言（from は center）で入れ、入れられるかは supervisor の状態で見る（pty・画面に触らない）
    conversationSend: async (name, text) => (await sessions.conversationSend?.(name, text)) === true,
    conversationBlock: (name) => sessions.conversationBlock?.(name) ?? null,
    // 代替の引継ぎの材料: hub に残っている直近の会話（止めた・眠った session の buffer も残っていれば使う）
    fallbackEvents: (name) => sessions.conversationOf?.(name)?.hub.page(name, { latest: true }, 40).events,
    dir: join(stateDir, "handoffs"),
    log,
  });
  // AgentEvent の配り先。配る順番は今までの onHook と同じ: 作業状態 → 最後の応答 → 外部記憶 → 承認の知らせ直し → リセッション
  agentEvents.subscribe((name, evs) => {
    const s = sessions.list().find((x) => x.name === name);
    if (s && activityTracker.applyEvents(name, evs, s.startedAt)) events.publish({ reason: "activity", name });
    // 待機中になったら、会話へ入れられなかった message を入れる（stand-in の session だけ）
    if (s) standIn.onActivity(name);
  });
  // claude の session が準備完了になった: 止める時に引き取った預かり（pending-sleep-messages）が残っていれば渡す（起こした時・restoreStored・deliverKept と重なる物は sleepGate が除く）
  // codex・stand-in の session は通さない。眠っている session は sleepGate が起こさない
  wireReadyHandoff({ events: agentEvents, infoOf, gate: () => sleepGate, log });
  // turn の終わりの最後の応答を desktop へ（GET /events の session-message）
  agentEvents.subscribe((name, evs) => publishLastMessage(events, name, evs));
  // 準備完了が来ない時の印に、部品が出した screen-block の種類を控える。
  // `ready` event は state を変えない: claude の準備完了は画面の読み取りが決め（外から見える時刻を変えない）、hook の SessionStart はその後に来ても先に来ても無視する。
  // 遠隔の URL を持たない部品は、`ready` で supervisor.markReady(name, "event") を呼ぶ（その部品を足す task で配線する）
  agentEvents.subscribe((name, evs) => {
    for (const ev of evs) if (ev.type === "screen-block") supervisor.noteScreenBlock(name, ev.kind);
  });
  // 部品が知らせた会話の id を記録へ（center の再起動で、同じ会話の続きを指す）
  agentEvents.subscribe((name, evs) => {
    for (const ev of evs) if (ev.type === "conversation") void sessions.noteConversation(name, ev.conversationId).catch((e) => log(`会話の id を記録できない: ${name} ${e instanceof Error ? e.message : String(e)}`));
  });
  // 外部記憶へ（応答を待たない。キューに積むだけ）
  agentEvents.subscribe((name, evs) => memoryEvents.onEvents(name, evs));
  // 起動の指示（app 再起動の確認・リセッション・起床）を引数で渡している起動は、承認の知らせ直しがその指示に足されている。引き受けが無い起動し直しだけ、ここで単独で知らせる
  agentEvents.subscribe((name, evs) => approvalNotifier?.onEvents(name, evs, startupInput.pending(name) || resession.pending(name)));
  // リセッション待ちの session の turn の終わりで再起動（応答は先に返る。実行は次の tick）
  agentEvents.subscribe((name, evs) => resession.onEvents(name, evs));
  const remoteAgents = createRemoteAgents({ link, sessions, onSettled: (name) => events.publish({ reason: "changed", name }) });
  const remotes = createRemoteManager({
    link,
    agentSelections: (owner) => sessions.remoteAgentRecordOf(owner),
    tracker,
    // launch の ws（http で待ち受けていれば、実際の port を使う）。宛先の host が決まらなければ undefined（remote_send が error）
    wsUrl: () => (httpPort === null || !config.token ? undefined : workerWsUrl({ bind: args.bind, port: httpPort, token: config.token, ...(config.publicHost ? { publicHost: config.publicHost } : {}) })),
    // center の居場所（launch の center と center-info。候補は呼ぶたびに interface から集め直す。publicHost が在れば先頭に足す）。token は ws と同じ派生 token
    center: () => (httpPort === null || !config.token ? undefined : centerEndpointOf({ bind: args.bind, port: httpPort, workerToken: workerTokenOf(config.token), ...(config.publicHost ? { publicHost: config.publicHost } : {}) })),
    // launch の schema（schema server /mcp/schemas の指し先。host は ws と同じ元、port は http の port）。値は log に出さない
    schema: schemaOf,
    // launch の workerArgs（center 共通の設定 workerArgs を引数に分けた物。launch ごとに引くので、画面で変えれば server を出し直さずに次の launch から効く）
    workerArgs: () => launchWorkerArgsOf(sessions.getCenterSettings().settings.workerArgs),
    store: createJsonListStore(join(stateDir, "remotes.json"), log),
    log,
    onSummaryChange: (name) => events.publish({ reason: "remote", name }),
    // launch の選択の形（version 1 / 2）を決める、カタログの今の採用の状態。送るたびに引く。store が無い間（宣言が空で file も無い・開けなかった）は undefined（従来の組み込みだけ version 1、他は送らない）
    catalog: () => {
      const snap = pluginCatalog?.store?.snapshot();
      return snap === undefined ? undefined : { revision: snap.revision, plugins: snap.plugins.map((p) => ({ pluginId: p.pluginId, pluginVersion: p.pluginVersion, enabled: p.enabled })) };
    },
    // session ごとの servers（無ければ center 共通）。sessions は先に作ってあるので直接引く
    serversOf: (owner) => sessions.serversOf(owner),
    memoryEvents,
    ready: () => sessions.whenLoaded(),
  });

  // 承認の台帳の動きを cap へ知らせる（完了の通知と同じ messenger の message。pull）。知らせ直しは session の起動し直しの最初の入力（起動直後の一斉の知らせは、その時 session の peer が居ないので持たない）
  approvalNotifier = createApprovalNotifier({ approvals, notify: (name, text) => link.notifyPeer(capSessionName(name), text), exists: (name) => sessions.list().some((s) => s.name === name), wordingOf: (name) => wordingFor(sessions.list().find((s) => s.name === name)?.agent), viaNotice: (name, text) => standIn.notify(name, text), blocked: (name) => infoOf(name)?.startupStalled === true, conversationOf: (name) => sessions.conversationOf?.(name)?.supervisor, log });

  let closing = false;
  let shutdownExitCode = 0;
  let http: HttpHandle | null = null;
  const shutdown = async (reason: string, exitCode = 0): Promise<void> => {
    // 正常停止の途中に例外が起きても異常終了を保持し、監督側の再起動判定へ渡す。
    if (exitCode !== 0) shutdownExitCode = exitCode;
    if (closing) return;
    closing = true;
    log(`終了開始: ${reason}`);
    pluginUpdater?.close();
    pluginCatalog?.close();
    const hard = setTimeout(() => {
      log("終了処理が間に合わず強制終了");
      supervisor.killAllSync("SIGKILL");
      stateLock.release();
      process.exit(1);
    }, config.remoteControl.stopGraceMs + HARD_EXIT_MARGIN_MS);
    hard.unref();
    // 起動の途中で止まる: 記録を読み終えるのを待っている操作を断り、まだ起こしていない session を起こさない
    sessions.stopRestore(`center が終わる（${reason}）`);
    try {
      // まだ終わっていない保存（会話の id 等）を待ってから止める（上限あり。SIGKILL は対象外）
      await sessions.flushPersists?.(PERSIST_FLUSH_MS);
      // 子の停止を最優先にする（http.close が長引いても子に signal が届くように）
      remotes.close();
      // 一時チャット（sub）の claude を止める（main と一緒に center の終了で残さない）
      await sessions.temp?.closeAll().catch((e) => {
        shutdownExitCode = 1;
        log(`一時チャットを閉じられない: ${e instanceof Error ? e.message : String(e)}`);
      });
      // 身代わりが常に受ける session（codex 等）は除く（身代わりが受けた物は身代わりの側で預かる）
      await handoff.keepOnClose(sessions.list().filter((x) => !x.sleeping && x.capabilities?.messenger !== "stand-in").map((x) => x.name));
      coordChild?.stop();
      claudeUsage.stop();
      memoryEvents.close();
      const results = await Promise.allSettled([supervisor.shutdown(), agentLogin.shutdown(), http?.close(), link.close(), sleepGate.close()]);
      for (const r of results) {
        if (r.status === "rejected") throw r.reason;
      }
    } catch (e) {
      shutdownExitCode = 1;
      log(`終了処理エラー: ${e instanceof Error ? e.message : String(e)}`);
    }
    log("終了");
    // 状態の書き込みが終わってから離す。途中で離すと、終了処理中の state を次の center が触る。
    stateLock.release();
    process.exit(shutdownExitCode);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGHUP", () => void shutdown("SIGHUP"));
  // 例外で落ちる場合も子を残さない
  process.on("uncaughtException", (e) => {
    log(`uncaughtException: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    void shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (e) => {
    log(`unhandledRejection: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    void shutdown("unhandledRejection", 1);
  });
  // どの経路で exit しても、残っている子には SIGKILL を送る（最後の砦。SIGKILL された時は走らない）
  process.on("exit", () => {
    supervisor.killAllSync("SIGKILL");
    stateLock.release();
  });
  // 読み手の消えた pipe への書込（EPIPE）で落ちない
  process.stderr.on("error", () => {});
  process.stdout.on("error", () => {});

  // カタログの同期の確かめのきっかけ。起動の時に center の版が前と違えば「center の更新」（受け手は #84 が足す）
  const catalogSync = createCatalogSyncTrigger(log);
  checkCenterUpdated({ file: join(stateDir, "center-version.json"), current: appVersion(), trigger: catalogSync, log });
  const catalogSyncService = pluginCatalog?.store ? createCatalogSync({ store: pluginCatalog.store, link, trigger: catalogSync, registered: () => registeredServers({ remotes: remotes.servers(), config: config.servers, sessions: sessions.list().map((x) => sessions.serversOf(x.name)) }), stateFile: join(stateDir, "catalog-state.json"), log }) : undefined;
  const makeServer = (launcher: boolean) => createCenterServer({ config, supervisor, link, sessions, remotes, login, log, launcher, resession, approvals });
  if (args.transport === "http") {
    // config に token が無い起動（bantou-center の本番。client は鍵で繋ぐ）は、center 自身が使う token を state dir に 1 度作って使う。client には渡さない
    if (!config.token) config.token = await ensureInternalToken(join(stateDir, "internal-token"));
    if (config.token.length < MIN_TOKEN_LEN) {
      throw new Error(`http transport には config の token（${MIN_TOKEN_LEN} 文字以上）が必要: ${configPath}`);
    }
    // client の鍵（鍵を取る接続は keyRanges の範囲の接続元だけ。範囲が無ければ誰にも渡さない）
    const clientKeys = await createClientKeys(join(stateDir, "client-keys.json"), log);
    const keyRange = createRangeCheck(config.keyRanges ?? []);
    http = await startHttpServer({
      isConversation: isConversationSession,
      clientKeys,
      keyRange,
      createServer: (launcher) => makeServer(launcher === true),
      ...(launcherKey ? { launcherKey } : {}),
      schemas: schemaSourceFromFile(join(stateDir, "center-settings.json"), log),
      createSessionServer: (owner) => mainOf(owner) !== undefined ? createSessionMcpServer({ remotes, link, owner: mainOf(owner)!, ...(approvals ? { approvals } : {}), wording: wordingFor(sessions.list().find((s) => s.name === mainOf(owner))?.agent), sub: { key: owner, conversations: { page: (s, cursor, limit) => sessions.conversationOf?.(s)?.hub.page(s, cursor, limit) ?? { events: [], oldestSeq: null, headSeq: 0, epoch: "", hasOlder: false, truncatedBefore: false, partial: [] } }, ...(sessions.temp ? { sendToMain: sessions.temp.sendToMain } : {}) } }) : createSessionMcpServer({ remotes, link, owner, resession, approvals, ...(standIn.isStandIn(owner) ? { messenger: { send: (o, to, text) => sleepGate.send(o, to, text), peers: (o) => sleepGate.peers(o) } } : {}), wording: wordingFor(sessions.list().find((s) => s.name === owner)?.agent) }),
      sessionAuth: sessionTokens,
      workerTracker: tracker,
      tempGate: (r) => handleGate({ authenticate: (n, t) => sessionTokens.authenticate(n, t), stateDir }, r),
      onStatusLine: (name, payload) => {
        const s = sessions.list().find((x) => x.name === name);
        // 会話の session は橋の usage だけ（B16。-p では呼ばれないが念のため）
        if (s && (s.state === "starting" || s.state === "connected") && !isConversationSession(name)) claudeUsage.applyStatusLine(name, payload, s.startedAt);
      },
      onHook: (name, payload) => {
        // hook の payload を読むのは claude の部品の 1 か所だけ。出た event の列を 1 つのまとまりとして配る
        const s = sessions.list().find((x) => x.name === name);
        if (s && (s.state === "starting" || s.state === "connected")) {
          const evs = eventsFromHook(payload, Date.now);
          // 会話の session は橋が同じ event を出す（B16。二重にしない）。外部記憶へも橋の event が agentEvents 経由で入る（R35 M1）
          routeHookEvents(name, evs, { conversation: isConversationSession(name), publish: (n, e) => agentEvents.publish(n, e), note: (n, e) => supervisor.noteEvents(n, e) });
        }
      },
      core,
      events,
      graphql: createGraphqlHandler(
        {
          config, supervisor, link, sessions, resession, remotes, remoteAgents, login, core, events, approvals,
          ...(pluginCatalog?.store ? { pluginCatalog: createPluginCatalogAdmin({ store: pluginCatalog.store, ...(pluginDistribution ? { adopt: (r) => pluginDistribution!.adopt(r), distribution: pluginDistribution } : {}), pendingFile: join(stateDir, "agent-plugin-pending.json"), retryBaseMs: 30_000, log, ...(pluginUpdater ? { updater: pluginUpdater } : {}), statuses: () => pluginCatalog!.statuses() }) } : {}),
          namedAgents, namedAgentSessions, agentHandover, agentLogin, agentAuth, agentCredential,
          catalogSync,
          ...(catalogSyncService ? { catalogSyncStatus: () => catalogSyncService.statuses() } : {}),
          centerUpdate: createCenterUpdate({ currentVersion: appVersion() ?? UNKNOWN_VERSION, working: () => workingSessionsOf(sessions.list()) }),
          ...(config.workspace ? { workspace: config.workspace } : {}), log,
          listSessionChanges: coalesceBySession((session) => listSessionChangesWithStatus(session, { url: sessions.getCenterSettings().settings.openspecUrl, schema: schemaOf() })),
          // 依頼の詳細・成果物・削除（開くたびに OpenSpec MCP を読む。答えを残さず、同時の要求の分け合いもしない）
          readSessionRequest: (session, id) => readRequestDetail(session, id, { url: sessions.getCenterSettings().settings.openspecUrl, schema: schemaOf() }),
          readSessionRequestArtifact: (session, id, name, capability) => readRequestArtifact(session, id, name, capability, { url: sessions.getCenterSettings().settings.openspecUrl, schema: schemaOf() }),
          deleteSessionRequest: (session, id) => deleteRequest(session, id, { url: sessions.getCenterSettings().settings.openspecUrl, schema: schemaOf() }),
        },
        log,
        launcherKey ? { launcherKey } : {},
      ),
      ...(config.workspace ? { workspace: config.workspace } : {}),
      port: listenPort,
      bind: args.bind,
      token: config.token,
      log,
    }).catch((e: unknown) => {
      // 事前の確認（assertPortFree）と listen の間に別の process が port を取った時の最後の守り
      if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") throw new PortInUseError(portInUseMessage(listenPort, "other"));
      throw e;
    });
    httpPort = http.port;
    // 統括の MCP の server（独立した process）。port・key は state dir の coordinator-mcp.json（初回に作る。以後は変わらない）
    try {
      coordState = await ensureCoordinatorState(stateDir, log);
      coordChild = startCoordinatorChild({ stateDir, centerUrl: `http://${centerHostOf(args.bind)}:${http.port}/mcp`, token: config.token, log });
    } catch (e) {
      coordState = null;
      log(`統括の MCP の server を起動しない: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (shouldWatchParent(args)) watchParent({ onOrphan: (reason) => void shutdown(reason) });
  } else {
    // stdio は起動元（stdin / stdout の相手）だけが呼べる
    const server = makeServer(true);
    const transport = new StdioServerTransport();
    transport.onclose = () => void shutdown("MCP stdio 切断");
    // SDK の stdio transport は stdin の EOF を検知しないので自前で見る
    process.stdin.once("end", () => void shutdown("stdin EOF"));
    await server.connect(transport);
    log("MCP stdio 接続");
  }

  // transport を先に繋いでから、控えの復元と autostart をバックグラウンドで進める
  claudeUsage.start();
  // 全行の login の確かめ（起動を待たせない。同時 3 行まで）
  agentAuth.checkAll("startup");
  // 一時チャットが開ける状態かを早く知る為に、壁の確かめと参照フォルダの写しを 1 回（log に 1 行）
  void sessions.temp?.selfCheck(join(dirname(resolve(configPath)), REFERENCE_PLUGINS_DIR));
  // 預かりの file は、session の復帰が済んでから戻す（復帰の前は一覧が空で、全部消えてしまう）
  // 記録を読む順（止まった削除の続き・リモートの控え → session）は startup-restore.ts。読み終えるまでに届いた操作は待つ
  void restoreOnStart({ sessions, handover: agentHandover, remotes, onBlocked: (reason) => { handoverBlocked = reason; }, log })
    .catch((e: unknown) => log(`session の復帰失敗: ${e instanceof Error ? e.message : String(e)}`)).then(() => standIn.restoreStored())
    .then(async () => {
      // 起きている claude の session に前の center の子の登録が残っていれば、その未読を控えへ引き取る（下で預かりへ移す）
      for (const s of sessions.list())
        if (s.sleeping !== true && !standIn.isStandIn(s.name))
          await adoptOrphanChild(standInSpoolDir(standInSpoolRoot, capSessionName(s.name)), { ...(config.brokerUrl ? { brokerUrl: config.brokerUrl } : {}), log });
      // 起きている claude の session には身代わりの子が居ない: 前の center の子が控えに残した分を、眠っている間の預かりと同じ道で渡す
      try {
        adoptAwakeSpools({ root: standInSpoolRoot, sessions: sessions.list().map((s) => ({ name: s.name, sleeping: s.sleeping === true, standIn: standIn.isStandIn(s.name) })), peerName: capSessionName, store: sleepStore, format: sleepMessageText, log });
      } catch (e) {
        log(`身代わりの控えを読めない: ${e instanceof Error ? e.message : String(e)}`);
      }
    })
    // 前の段が失敗しても復元を呼ぶ（呼ばないと gate が「復元の前」のまま、後の知らせを渡さない）
    .catch((e: unknown) => log(`身代わりの控えの復元失敗: ${e instanceof Error ? e.message : String(e)}`))
    .then(() => sleepGate.restoreStored());
  // エージェントの一覧の「使っている session」は、記録を読み終えてから数え直す（読み込み中に開いた画面へ知らせる）
  void sessions.whenLoaded(Infinity).then(async () => { for (const a of await namedAgents.list()) agentAuth.notify(a.id); }).catch(() => undefined);
  for (const p of config.projects) {
    if (!p.autostart) continue;
    // 共通の設定（追加指示など）も記録と一緒に読むので、読み終えてから起こす（上限なし）
    sessions.whenLoaded(Infinity).then(() => sessions.start(p.name, { auto: true })).catch((e: unknown) => {
      log(`autostart 失敗: project=${p.name} ${e instanceof Error ? e.message : String(e)}`);
    });
  }
}
