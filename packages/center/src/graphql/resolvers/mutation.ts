import { GraphQLError } from "graphql";
import { z } from "zod";
import { ApprovalError, type ApprovalClient, type ApprovalErrorCode } from "../../approvals.js";
import { ATTACHMENT_TYPES, AttachmentError, MAX_ATTACHMENT_BYTES, matchesMagic, mediaType, saveAttachment } from "../../attachments.js";
import { CenterUpdateRefused, CenterUpdateUnavailable } from "../../center-update.js";
import { LOGIN_CODE } from "../../login.js";
import { centerSettingsPatchSchema, projectSettingsPatchSchema } from "../../project-settings.js";
import { workerReplySchema } from "../../remotes.js";
import { AGENT_OPTION_MAX_LENGTH, MODEL_MAX_LENGTH, SESSION_NAME, repositoryChoiceSchema, sessionRepositoryPublishSchema } from "../../sessions.js";
import { RepoError } from "../../project-repo/contract.js";
import type { GraphqlContext } from "../context.js";
import { AGENT_GONE, checkExecutable, isKind } from "../../named-agents.js";
import { githubFlowView, githubInstallationIds, namedAgentView, repoFailed } from "./query.js";
import { DefaultAgentError, DefaultModelError } from "../../named-agents.js";
import { SessionModelError } from "../../session-model.js";
import { modelForCreate, modelForUpdate } from "../../agent-model-input.js";

/** 失敗は OPERATION_FAILED のまま（古い画面の為）。定義の失敗は extensions.agentCode に code（model_required / unknown_model / wrong_plugin / catalog_unavailable / default_required）を付ける。 */
const opFailed = (e: unknown): GraphQLError => {
  const agentCode = e instanceof DefaultModelError || e instanceof DefaultAgentError || e instanceof SessionModelError ? e.code : undefined;
  // リポジトリの断り（RepoError）は extensions.repoCode に code を付ける
  return new GraphQLError(e instanceof Error ? e.message : String(e), { extensions: { code: "OPERATION_FAILED", ...(agentCode ? { agentCode } : {}), ...(e instanceof RepoError ? { repoCode: e.code } : {}) } });
};

/**
 * Mutation の resolver（schema-mutation.ts の field と 1 対 1。設計書 2.3 / 3 節）。
 * center の service（SessionManager・RemoteControlSupervisor・LoginFlow・Core・ServerLink・RemoteManager）を context 経由で
 * MCP の道具・HTTP route と同じ関数で呼ぶ。入力の検査も同じ zod の定義を使う。
 * 決定 6: 呼び出し元で client を分けない。MCP の道具が起動元以外に課していた `assertCenterOnly`（launcher 鍵）は掛けない。
 */
type Resolver = (parent: unknown, args: Record<string, unknown>, ctx: GraphqlContext) => unknown;

const sessionName = z.string().regex(SESSION_NAME, "英数字と _ - のみ");
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** 空でなく、4 文字ずつで、padding は末尾だけの base64（terminalInput。空の入力・長さの不正は通さない）。 */
const BASE64_STRICT = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** 入力の誤り（client が直せる）。extensions.code = BAD_USER_INPUT。 */
function badInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "BAD_USER_INPUT" } });
}

/** zod で検査する（MCP の道具の inputSchema と同じ定義を使う）。誤りは BAD_USER_INPUT で返す。 */
function parse<S extends z.ZodRawShape>(shape: S, input: Record<string, unknown>): z.infer<z.ZodObject<S>> {
  const r = z.object(shape).safeParse(input);
  if (!r.success) throw badInput(r.error.issues.map((i) => `${i.path.join(".") || "入力"}: ${i.message}`).join(" / "));
  return r.data;
}

/** 省略可の引数の null を「指定なし」にする（GraphQL の `field: null` と省略を同じに扱う）。 */
function dropNull<T extends Record<string, unknown>>(o: T): { [K in keyof T]: Exclude<T[K], null> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as { [K in keyof T]: Exclude<T[K], null> };
}

/**
 * service が投げた Error を、message つきで client に返す（yoga は素の Error を mask するので、MCP の `{ error }` と同じく
 * 理由を返すには GraphQLError にする）。extensions.code = OPERATION_FAILED。
 */
async function run<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GraphQLError) throw e;
    throw opFailed(e);
  }
}

/** 登録済みの session の端末だけ受ける（`/sessions/<n>/input|resize|attachments` の 404 と同じ）。 */
function requireTerminal(ctx: GraphqlContext, session: string): void {
  if (!ctx.services.core.has(session)) throw new GraphQLError("未定義の session", { extensions: { code: "NOT_FOUND" } });
}

/**
 * 添付を受ける session か（C3: 会話の session は core に端末が無くても受ける。添付の保存は端末と同じ）。
 * 印の無い session（TUI）は前と同じく core に在る時だけ（保存されていても core に無ければ NOT_FOUND）。
 */
function requireSession(ctx: GraphqlContext, session: string): void {
  if (ctx.services.core.has(session) || isConversation(ctx, session)) return;
  throw new GraphQLError("未定義の session", { extensions: { code: "NOT_FOUND" } });
}

/** 会話の表示の session か（C3。端末の入力・大きさの変更は false を返して断る。docs/design/conversation-view.md 3.3）。 */
const isConversation = (ctx: GraphqlContext, session: string): boolean => ctx.services.sessions.conversationOf?.(session) !== undefined;

const notRunning = (): GraphQLError => new GraphQLError("session が実行中でない", { extensions: { code: "OPERATION_FAILED" } });

export const estimateView = (e: import("../../agent-delete-handover.js").Estimate) => ({ ...e, moves: e.moves.map((m) => ({ ...m, session: m.name })) });

export const mutationResolvers: Record<string, Resolver> = {
  createNamedAgent: async (_p, args, { services }) => {
    const store = services.namedAgents;
    if (!store) throw opFailed(new Error("名前つきの agent を扱えない center"));
    try {
      const a = await store.create({ name: String(args.name), kind: String(args.kind), path: args.path == null ? null : String(args.path), color: args.color == null ? null : String(args.color), defaultModelId: modelForCreate(String(args.kind), args) });
      services.agentAuth?.notify(a.id);
      void services.agentAuth?.check(a.id, false);
      return namedAgentView(a, [], await store.versionOf(a), services.agentAuth?.statusOf(a.id));
    } catch (e) { throw opFailed(e); }
  },
  updateNamedAgent: async (_p, args, { services }) => {
    const store = services.namedAgents;
    if (!store) throw opFailed(new Error("名前つきの agent を扱えない center"));
    try {
      if (services.agentLogin?.hasActiveAttempt(String(args.id))) throw new Error("ログインの途中。終えるかやめてから名前や path を替える");
      const cur = await store.get(String(args.id));
      const defaultModelId = cur ? modelForUpdate(cur.kind, cur.defaultModelId, args) : undefined;
      const a = await store.update(String(args.id), { name: args.name == null ? null : String(args.name), path: args.path == null ? null : String(args.path), clearPath: args.clearPath === true, color: args.color == null ? null : String(args.color), ...(defaultModelId !== undefined ? { defaultModelId } : {}) });
      if (args.path != null || args.clearPath === true) { services.agentLogin?.forgetAgentLoginCheck?.(a.id); services.agentAuth?.invalidate(a.id); }
      services.agentAuth?.notify(a.id);
      // path を変えた時は版の覚えが別の key になり取り直す。sessions は「次の起動から新しい実行 file を使う」session（動いている物は起こし直さない）
      return namedAgentView(a, services.namedAgentSessions?.(a.id) ?? [], await store.versionOf(a), services.agentAuth?.statusOf(a.id));
    } catch (e) { throw opFailed(e); }
  },
  setDefaultAgent: async (_p, args, { services }) => {
    const store = services.namedAgents;
    if (!store) throw opFailed(new Error("名前つきの agent を扱えない center"));
    try {
      const r = await store.setDefault(args.agentId == null ? null : String(args.agentId));
      const ids = [...new Set([r.before, r.after].filter((x): x is string => !!x))];
      for (const id of ids) services.agentAuth?.notify(id);
      const out = [];
      for (const id of ids) { const a = await store.get(id); if (a) out.push(namedAgentView(a, services.namedAgentSessions?.(a.id) ?? [], await store.versionOf(a), services.agentAuth?.statusOf(a.id))); }
      return out;
    } catch (e) { throw opFailed(e); }
  },
  deleteNamedAgent: async (_p, args, { services }) => {
    const store = services.namedAgents;
    if (!store) throw opFailed(new Error("名前つきの agent を扱えない center"));
    try {
      if (services.agentLogin?.hasActiveAttempt(String(args.id))) throw new Error("ログインの途中。終えるかやめてから外す");
      const removed = await store.remove(String(args.id));
      if (removed) { services.agentAuth?.forget(String(args.id)); services.agentAuth?.notify(String(args.id)); }
      return removed;
    } catch (e) { throw opFailed(e); }
  },
  deleteNamedAgentWithHandover: async (_p, args, { services }) => {
    const store = services.namedAgents;
    if (!store) throw opFailed(new Error("名前つきの agent を扱えない center"));
    try {
      const id = String(args.id);
      if (services.agentLogin?.hasActiveAttempt(id)) throw new Error("ログインの途中。終えるかやめてから外す");
      const ex = args.expected as { targetAgentId?: string | null; targetModelId?: string | null; willBeUnassigned: boolean; movingCount: number; deferredCount: number } | null | undefined;
      const view = ex ? { targetAgentId: ex.targetAgentId ?? null, targetModelId: ex.targetModelId ?? null, willBeUnassigned: ex.willBeUnassigned === true, movingCount: ex.movingCount, deferredCount: ex.deferredCount } : undefined;
      // expected が無い（古い画面）は confirmed を使わず、使う session が在れば断る
      let report: import("../../named-agents.js").RemoveReport | undefined;
      const removed = await store.remove(id, { confirmed: view ? true : false, ...(view ? { view } : {}), report: (r) => { report = r; } });
      if (report && "stale" in report) return { executed: false, removed: false, movedCount: 0, deferredCount: 0, differences: [], estimate: estimateView(report.stale) };
      if (removed) { services.agentAuth?.forget(id); services.agentAuth?.notify(id); }
      if (!report || !("result" in report)) throw new Error("削除の結果を取れない");
      const r = report.result;
      const differences = [...r.differences];
      if (view && !r.already && r.estimate.movingCount !== view.movingCount) differences.push(`移す数が見積りと違う（見積り ${view.movingCount} → 実際 ${r.estimate.movingCount}）`);
      if (view && !r.already && r.deferred.length !== view.deferredCount) differences.push(`後から移す数が見積りと違う（見積り ${view.deferredCount} → 実際 ${r.deferred.length}）`);
      return { executed: true, removed, movedCount: r.estimate.movingCount, deferredCount: r.deferred.length, differences, estimate: estimateView(r.estimate) };
    } catch (e) { throw opFailed(e); }
  },
  // 名前つきの agent の login。断る時は理由の文（code・URL を入れない）を OPERATION_FAILED で返す
  startAgentLogin: async (_p, args, { services }) => {
    const m = services.agentLogin;
    if (!m) throw opFailed(new Error("名前つきの agent の login を扱えない center"));
    // 使っている session・信頼した dir の引き継ぎは session の記録から引く
    try { await services.sessions?.whenLoaded?.(); const r = await m.startAgentLogin(String(args.agentId)); services.agentAuth?.notify(String(args.agentId)); return r; } catch (e) { throw opFailed(e); }
  },
  submitAgentLoginCode: async (_p, args, { services }) => {
    const m = services.agentLogin;
    if (!m) throw opFailed(new Error("名前つきの agent の login を扱えない center"));
    try { return await m.submitAgentLoginCode(String(args.attemptId), String(args.code)); } catch (e) { throw opFailed(e); }
  },
  cancelAgentLogin: async (_p, args, { services }) => {
    const m = services.agentLogin;
    if (!m) throw opFailed(new Error("名前つきの agent の login を扱えない center"));
    try { const r = await m.cancelAgentLogin(String(args.attemptId)); services.agentAuth?.notify(r.agentId); return r; } catch (e) { throw opFailed(e); }
  },
  checkAgentLogin: async (_p, args, { services }) => {
    const m = services.agentLogin;
    const store = services.namedAgents;
    if (!m || !store) throw opFailed(new Error("名前つきの agent の login を扱えない center"));
    try {
      const id = String(args.agentId);
      if (!(await store.get(id))) throw new Error(AGENT_GONE);
      // 今すぐ確かめ直す（覚えを使わない。「確認中」を見せる）
      if (services.agentAuth) await services.agentAuth.check(id, true); else await m.checkAgentLogin(id);
      const a = await store.get(id);
      if (!a) throw new Error(AGENT_GONE);
      return namedAgentView(a, services.namedAgentSessions?.(a.id) ?? [], await store.versionOf(a), services.agentAuth?.statusOf(a.id));
    } catch (e) { throw opFailed(e); }
  },
  // クレデンシャルの貼り付け（A.8）。値は agent-credential の中だけで使う。この resolver は値を log・error・返事に出さない（例外の文も使わない）
  submitAgentCredential: async (_p, args, { services }) => {
    const m = services.agentCredential;
    const store = services.namedAgents;
    if (!m || !store) return { ok: false, reason: "貼り付けを扱えない center", agent: null };
    const id = String(args.agentId);
    try { await services.sessions?.whenLoaded?.(); } catch (e) { return { ok: false, reason: (e as Error).message, agent: null }; }
    const r = await m.submit(id, typeof args.credential === "string" ? args.credential : "");
    let agent = null;
    if (r.agent) agent = namedAgentView({ ...r.agent, isDefault: false }, services.namedAgentSessions?.(r.agent.id) ?? [], await store.versionOf(r.agent).catch(() => ({ version: null, versionReason: null })), services.agentAuth?.statusOf(r.agent.id), r.agent.method ? r.agent.method.toUpperCase() : null);
    return { ok: r.ok, reason: r.reason, agent };
  },
  // Gitea の接続（#226）。password・otp は service の中だけで使う。この resolver は値を log・error・返事に出さない
  connectGitea: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      const str = (v: unknown): string => (typeof v === "string" ? v : "");
      const r = await services.repo.connectGitea({ baseUrl: str(args.baseUrl), username: str(args.username), password: str(args.password), ...(typeof args.otp === "string" && args.otp !== "" ? { otp: args.otp } : {}) });
      return { connection: r.connection, remainingToken: r.remainingToken ?? null, message: r.message ?? null };
    } catch (e) {
      throw repoFailed(e);
    }
  },
  // GitHub の接続（#225）。device code は service の中だけに在る。この resolver は user code を log に出さない
  startGithubConnect: async (_p, _a, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      return githubFlowView(await services.repo.github.startConnect());
    } catch (e) {
      throw repoFailed(e);
    }
  },
  completeGithubConnect: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      return await services.repo.github.completeConnect(String(args.flowId), githubInstallationIds(args.installationIds));
    } catch (e) {
      throw repoFailed(e);
    }
  },
  cancelGithubConnect: (_p, args, { services }) => services.repo?.github.cancelConnect(String(args.flowId)) ?? false,
  addGithubInstallations: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      return await services.repo.github.addInstallations(String(args.connection), githubInstallationIds(args.installationIds));
    } catch (e) {
      throw repoFailed(e);
    }
  },
  disconnectRepoConnection: async (_p, args, { services }) => {
    try {
      if (!services.repo) throw new RepoError("failed", "リポジトリの接続を扱えない center");
      const r = await services.repo.disconnect(String(args.id));
      return { id: r.id, removed: r.removed, remoteToken: r.remoteToken, tokenName: r.tokenName ?? null, message: r.message ?? null };
    } catch (e) {
      throw repoFailed(e);
    }
  },
  checkAgentExecutable: async (_p, args) => {
    const kind = String(args.kind);
    if (!isKind(kind)) return { ok: false, kind: null, resolvedPath: null, version: null, reason: `種類が不明（${kind}）`, warning: null };
    const r = await checkExecutable(kind, String(args.path));
    return r.ok ? { ok: true, kind: r.kind, resolvedPath: r.resolvedPath, version: r.version, reason: null, warning: r.warning ?? null } : { ok: false, kind: null, resolvedPath: null, version: null, reason: r.reason, warning: null };
  },
  createSession: (_p, args, { services }) =>
    run(async () => {
      const { name, path, settings, agent, agentId, model, repository } = parse(
        { name: sessionName, path: z.string().min(1).optional(), settings: projectSettingsPatchSchema.optional(), agent: z.string().min(1).optional(), agentId: z.string().min(1).max(64).optional(), model: z.string().min(1).max(MODEL_MAX_LENGTH).optional(), repository: repositoryChoiceSchema.optional() },
        // repository の中の null も「指定なし」にする（input の省略可の項目）
        dropNull({ ...args, ...(args.repository && typeof args.repository === "object" ? { repository: dropNull(args.repository as Record<string, unknown>) } : {}) }),
      );
      return services.sessions.create({ name, ...(path !== undefined ? { path } : {}), ...(repository !== undefined ? { repository } : {}), ...(settings !== undefined ? { settings } : {}), ...(agent !== undefined ? { agent } : {}), ...(agentId !== undefined ? { agentId } : {}), ...(model !== undefined ? { model } : {}) });
    }),

  // ローカル git → 新規のリモートへの付け替え（#227）。RepoError は run が extensions.repoCode を付ける
  publishSessionRepository: (_p, args, { services }) =>
    run(async () => {
      const { name, connection, owner, repoName, private: priv } = parse(sessionRepositoryPublishSchema, dropNull(args));
      return services.sessions.publishRepository({ name, connection, owner, repoName, ...(priv !== undefined ? { private: priv } : {}) });
    }),

  // session の agent を入れ替える（docs/design/named-agents.md 6 章）。動いている session は resession と同じ安全確認を通す
  setSessionAgent: (_p, args, { services }) =>
    run(async () => {
      const { name, agentId, acknowledgeNewConversation } = parse({ name: sessionName, agentId: z.string().min(1).max(64), acknowledgeNewConversation: z.boolean().optional() }, dropNull(args));
      const refusal = (n: string): string | null => (services.resession.switchRefusal ? services.resession.switchRefusal(n) : "この center では動いている session の安全確認ができない");
      const r = await services.sessions.setAgent(name, agentId, { ...(acknowledgeNewConversation !== undefined ? { acknowledgeNewConversation } : {}), refusal });
      return r.info;
    }),

  // session ごとの model を保存する（W32。null で既定）。restart: true かつ動いている session は、起こし直して新しい model で続ける（会話は resume）。眠っている session は起こさない
  setSessionModel: (_p, args, { services }) =>
    run(async () => {
      const { name, model, restart, interrupt } = parse({ name: sessionName, model: z.string().max(MODEL_MAX_LENGTH).optional(), restart: z.boolean().optional(), interrupt: z.boolean().optional() }, dropNull(args));
      // restart の安全確認・stop / start は sessions の serial の中（W38）。断る・失敗した時も保存は済み、答えの modelRestarted / modelRestartReason で返す
      return services.sessions.setModel(name, model ?? null, { restart: restart === true, interrupt: interrupt === true });
    }),

  // エージェントごとの設定の 1 項目を保存する（model 以外。次の起動から効く）。鍵と値の検査は sessions の中（記述表 options）
  setSessionAgentOption: (_p, args, { services }) =>
    run(async () => {
      const { name, key, value } = parse({ name: sessionName, key: z.string().min(1).max(64), value: z.string().max(AGENT_OPTION_MAX_LENGTH).optional() }, dropNull(args));
      return services.sessions.setAgentOption(name, key, value ?? null);
    }),

  updateSession: (_p, args, { services }) =>
    run(async () => {
      const input = parse(
        { name: sessionName, newName: sessionName.optional(), path: z.string().min(1).optional(), move: z.boolean().optional() },
        dropNull(args),
      );
      return services.sessions.update(input);
    }),

  // MCP の session_sleep と同じ入口（resession.requestSleep）。引継ぎを頼んで受理して即返す。断る時（作業中など）は理由つきの error（OPERATION_FAILED）
  sleepSession: (_p, args, { services }) =>
    run(async () => {
      const { name } = parse({ name: sessionName }, args);
      // 裏の作業が在るか分からない session は、利用者が承知した印（省略可）がある時だけ眠らせる。省略時は断る
      const ack = (args as { acknowledgeUnknownBackground?: unknown }).acknowledgeUnknownBackground === true;
      return ack ? services.resession.requestSleep(name, { acknowledgeUnknownBackground: true }) : services.resession.requestSleep(name);
    }),

  wakeSession: (_p, args, { services }) =>
    run(async () => {
      const { name } = parse({ name: sessionName }, args);
      return services.sessions.wake(name);
    }),

  // MCP の rc_stop と同じ入口（sessions.stop）。引継ぎは作らず、記録は残す
  stopSession: (_p, args, { services }) =>
    run(async () => {
      const { name } = parse({ name: sessionName }, args);
      await services.sessions.stop(name);
      return true;
    }),

  updateSessionSettings: (_p, args, { services }) =>
    run(async () => {
      const { name, settings } = parse({ name: sessionName, settings: projectSettingsPatchSchema }, args);
      return (await services.sessions.updateSettings(name, settings)).settings;
    }),

  updateCenterSettings: (_p, args, { services }) =>
    run(async () => {
      const { settings } = parse({ settings: centerSettingsPatchSchema }, args);
      return (await services.sessions.updateCenterSettings(settings)).settings;
    }),

  startSessionLogin: (_p, args, { services }) =>
    run(async () => {
      const { name } = parse({ name: sessionName }, args);
      if (!services.login) throw new Error("再ログインは使えない（pty 入力が無い）");
      return services.login.start(name);
    }),

  // ok: false（コード不正・keychain のロック）は結果の ok / error で返す（error にしない）
  submitSessionLoginCode: (_p, args, { services }) =>
    run(async () => {
      const { name, code } = parse({ name: sessionName, code: z.string().regex(LOGIN_CODE, "英数字と # _ - のみ（512 文字まで）") }, args);
      if (!services.login) throw new Error("再ログインは使えない（pty 入力が無い）");
      const r = await services.login.code(name, code);
      // GraphQL の enum の値は `_`（invalid_code / save_failed）。部品の種類は `-`
      return { ...r, reason: r.reason === undefined || r.reason === null ? null : r.reason.replace("-", "_") };
    }),

  // 今の `rc_stop` → `rc_start(resume)` の 2 手と同じ（スリープ中は起こす）
  restartSession: (_p, args, { services }) =>
    run(async () => {
      const { name } = parse({ name: sessionName }, args);
      // 会話の session は sessions の入口を通す（生の supervisor は会話の supervisor と一時チャットを止めず、端末の道の起動を拒否する）
      await services.sessions.stop(name);
      await services.sessions.restartSession(name);
      return true;
    }),

  setServerMaxParallel: (_p, args, { services }) =>
    run(async () => {
      // 省いた時は error（既定に戻すのは明示の null だけ）
      if (!Object.hasOwn(args, "maxParallel") || args.maxParallel === undefined) throw new Error("maxParallel を指定する（既定に戻すなら null）");
      const value = args.maxParallel === null ? null : Number(args.maxParallel);
      const r = await services.link.setMaxParallel(String(args.server), value);
      return r.ok ? { server: r.server, ok: true, error: null, maxParallel: r.maxParallel } : { server: r.server, ok: false, error: r.error, maxParallel: r.maxParallel };
    }),

  addAgentPlugin: (_p, args, ctx) => pluginCall(ctx, (a) => a.add({ pluginId: args.pluginId, source: args.source })),
  setAgentPluginEnabled: (_p, args, ctx) => pluginCall(ctx, (a) => a.setEnabled(args.pluginId, args.enabled === true)),
  removeAgentPlugin: (_p, args, ctx) => pluginCall(ctx, (a) => a.remove(args.pluginId)),
  setAgentPluginExecution: (_p, args, ctx) => pluginCall(ctx, (a) => a.setExecution(args.pluginId, args.execution)),

  setRemoteAgent: (_p, args, { services }) =>
    run(async () => {
      if (!services.remoteAgents) throw new Error("remoteAgents が使えない");
      return services.remoteAgents.save(String(args.session), String(args.server), String(args.pluginId), String(args.modelId));
    }),

  removeRemoteAgent: (_p, args, { services }) =>
    run(async () => {
      if (!services.remoteAgents) throw new Error("remoteAgents が使えない");
      return services.remoteAgents.remove(String(args.session), String(args.server));
    }),

  replyWorker: (_p, args, { services }) =>
    run(async () => {
      const input = parse(workerReplySchema, dropNull({ server: args.server, session_id: args.sessionId, order: args.order, content: args.content }));
      await services.remotes.reply(input);
      return true;
    }),

  // E2-1: 端末の口は残すが、どの session にも何もせず false（案内は terminalOutput が流す。schema は変えない）
  terminalInput: (_p, args) =>
    run(() => {
      parse({ session: sessionName, dataB64: z.string().min(1, "base64 文字列").regex(BASE64_STRICT, "base64 文字列") }, args);
      return false;
    }),

  terminalResize: (_p, args) =>
    run(() => {
      const size = z.number().int().min(1).max(1000);
      parse({ session: sessionName, cols: size, rows: size }, args);
      return false;
    }),

  // POST /sessions/<n>/attachments と同じ検査・同じ保存（attachments.ts）。bytes は base64 で受ける（#7 の仮の入力）
  attachToSession: (_p, args, ctx) =>
    run(async () => {
      const { session, type: rawType, dataB64 } = parse({ session: sessionName, type: z.string(), dataB64: z.string() }, args);
      requireSession(ctx, session);
      const { workspace, log } = ctx.services;
      const refuse = (message: string): never => {
        log(`添付を拒否: session=${session} reason=${message}`);
        throw badInput(message);
      };
      if (!workspace) throw new Error("center に workspace が無い（config の workspace を設定する）");
      const type = mediaType(rawType);
      if (!ATTACHMENT_TYPES[type]) return refuse(`未対応の型: ${type || "(なし)"}（png / jpeg / gif / webp のみ）`);
      // 復号の前に大きさを見る（base64 は 4/3 倍）
      if (dataB64.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) return refuse(`1 枚 ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB まで`);
      if (!BASE64.test(dataB64)) return refuse("dataB64 は base64 文字列");
      const body = Buffer.from(dataB64, "base64");
      if (body.length > MAX_ATTACHMENT_BYTES) return refuse(`1 枚 ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB まで`);
      if (body.length === 0) return refuse("本文が空");
      if (!matchesMagic(type, body)) return refuse(`中身が ${type} の画像でない`);
      try {
        const saved = await saveAttachment({ workspace, session, type, body });
        log(`添付を保存: session=${session} bytes=${saved.bytes} path=${saved.path}`);
        return { path: saved.path, bytes: saved.bytes };
      } catch (e) {
        if (e instanceof AttachmentError) throw badInput(e.message);
        log(`添付の保存失敗: session=${session} ${e instanceof Error ? e.message : String(e)}`);
        throw new Error("保存に失敗した");
      }
    }),

  // 承認の確定・取り消し。承認用の鍵（desktop の種類）だけ。session の token は /graphql を通らず、mcp の種類の鍵はここで断る
  resolveApproval: (_p, args, ctx) =>
    approvalCall(ctx, (client) => ctx.services.approvals.resolve(String(args.id), String(args.option), client)),
  rejectApproval: (_p, args, ctx) => approvalCall(ctx, (client) => ctx.services.approvals.reject(String(args.id), client)),
  revokeApproval: (_p, args, ctx) => approvalCall(ctx, (client) => ctx.services.approvals.revoke(String(args.id), client)),

  // Desktop の更新の後の再接続の知らせ。desktop の種類の鍵だけ（mcp の種類・session の鍵・鍵なしは断る）
  reportDesktopUpdated: (_p, args, ctx) => {
    if (!ctx.client || ctx.client.kind !== "desktop") {
      throw new GraphQLError("Desktop の更新の知らせは desktop の種類の鍵だけが呼べる", { extensions: { code: "FORBIDDEN" } });
    }
    const { appVersion, previousVersion } = parse({ appVersion: z.string().min(1).max(64), previousVersion: z.string().max(64).nullish() }, args);
    ctx.services.catalogSync?.emit({ reason: "desktop-updated", appVersion, ...(previousVersion ? { previousVersion } : {}) });
    return true;
  },

  // center の更新。全 session を落とす操作なので、承認と同じく desktop の種類の鍵だけ（session の agent の鍵・鍵なしは断る）
  checkCenterUpdate: (_p, _a, ctx) => updateCall(ctx, () => ctx.services.centerUpdate.check()),
  startCenterUpdate: (_p, args, ctx) =>
    updateCall(ctx, async () => {
      const { version, host, acknowledgedSessions } = parse(
        { version: z.string().min(1).max(64), host: z.string().max(256), acknowledgedSessions: z.array(z.string().max(256)).max(1000) },
        args,
      );
      await ctx.services.centerUpdate.start(version, host, acknowledgedSessions);
      return { accepted: true };
    }),
};

/** エージェントプラグイン管理の書き込み。desktop の種類の鍵だけ（mcp 種・鍵無しは FORBIDDEN）。入力の誤りは BAD_USER_INPUT。 */
async function pluginCall(ctx: GraphqlContext, fn: (a: import("../../plugin-catalog-admin.js").PluginCatalogAdmin) => Promise<unknown>): Promise<unknown> {
  if (!ctx.client || ctx.client.kind !== "desktop") {
    throw new GraphQLError("エージェントプラグインの管理は desktop の種類の鍵だけが呼べる", { extensions: { code: "FORBIDDEN" } });
  }
  const admin = ctx.services.pluginCatalog;
  if (!admin) throw new GraphQLError("実行カタログが使えない", { extensions: { code: "OPERATION_FAILED" } });
  try {
    return await fn(admin);
  } catch (e) {
    throw badInput(e instanceof Error ? e.message : String(e));
  }
}

/** center の更新の入口。desktop の種類の鍵だけ。center-app の拒否・不通は理由つきの error にする。 */
async function updateCall(ctx: GraphqlContext, fn: () => Promise<unknown>): Promise<unknown> {
  if (!ctx.client || ctx.client.kind !== "desktop") {
    throw new GraphQLError("center の更新は desktop の種類の鍵だけが呼べる", { extensions: { code: "FORBIDDEN" } });
  }
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CenterUpdateRefused) {
      throw new GraphQLError(e.message, { extensions: { code: e.code === "bad_request" ? "BAD_USER_INPUT" : "OPERATION_FAILED", updateCode: e.code } });
    }
    if (e instanceof CenterUpdateUnavailable) throw new GraphQLError(e.message, { extensions: { code: "OPERATION_FAILED" } });
    throw e;
  }
}

const APPROVAL_CODES: Record<ApprovalErrorCode, string> = {
  NOT_FOUND: "NOT_FOUND",
  ALREADY_RESOLVED: "ALREADY_RESOLVED",
  BAD_STATE: "OPERATION_FAILED",
  BUSY: "OPERATION_FAILED",
  BAD_INPUT: "BAD_USER_INPUT",
  CORRUPT: "OPERATION_FAILED",
};

/** 確定・取り消しの入口。鍵の種類が desktop でなければ断る（素性が無い時も断る）。台帳の error は理由つきで返す。 */
async function approvalCall(ctx: GraphqlContext, fn: (client: ApprovalClient) => Promise<unknown>): Promise<unknown> {
  const client = ctx.client;
  if (!client || client.kind !== "desktop") {
    throw new GraphQLError("承認の確定・取り消しは承認用の鍵（desktop の種類）だけが呼べる", { extensions: { code: "FORBIDDEN" } });
  }
  try {
    return await fn({ kind: client.kind, id: client.id });
  } catch (e) {
    if (e instanceof ApprovalError) throw new GraphQLError(e.message, { extensions: { code: APPROVAL_CODES[e.code] } });
    throw e;
  }
}
