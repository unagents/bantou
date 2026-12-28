// GitHub の接続を台帳（connections.ts）へ繋ぐ（#225。設計 4 節・15.1・16 節 D2〜D5）。
//   - 1 接続 = 1 org の installation。token は承認した GitHub の利用者（account）に 1 組だけ置き、その利用者から足した接続が共有する
//     （refresh token は使うたびに切り替わるので、接続ごとに写しを持つと片方の更新でもう片方が死ぬ）。更新の 1 本化も account ごと。
//   - 接続の追加は device flow。ブラウザが center と別の機械に在っても動く（戻り先の URL を使わない）。
//     device code は center の中だけに置き、center が裏で poll する。画面へ出すのは user code と開く URL だけ。
//   - 進行中の流れは memory の中だけ（数に上限・期限で掃除）。center を再起動すると消える。
//   - 応答・log・Error の文に token・device code・user code を入れない。
import { randomBytes } from "node:crypto";
import type { Logger } from "../../log.js";
import { RepoError, type RepoConnectionInfo, type RepoProvider } from "../contract.js";
import type { RepoConnectionStore } from "../connections.js";
import { createGithubDeviceFlow, type GithubDeviceFlow, type GithubDeviceFlowSession } from "./device-flow.js";
import { apiError, apiRequest, resolveGithubOptions, type FetchLike, type GithubAppOptions } from "./http.js";
import { assertAcceptableInstallation, githubInstallUrl, listGithubInstallations, type GithubInstallationCandidate } from "./installations.js";
import { createGithubProvider } from "./provider.js";
import { createGithubTokenSource, type GithubTokens, type GithubTokenSource } from "./tokens.js";

/** center の設定（config の `github`）から渡す GitHub App の値。 */
export interface GithubAppConfig {
  clientId: string;
  appSlug: string;
}

/** 進行中の流れの上限（超えたら、終わった物・古い物から捨てる）。 */
export const GITHUB_MAX_FLOWS = 8;
/** 承認の後、org を選び終えるまで流れを残す時間。 */
export const GITHUB_AUTHORIZED_TTL_MS = 30 * 60 * 1000;
/** 終わった流れ（期限切れ・断り・失敗）の状態を、画面が読めるよう残す時間。 */
export const GITHUB_FINISHED_TTL_MS = 10 * 60 * 1000;
/** poll がこの回数続けて失敗したら、流れを failed にする。 */
const MAX_POLL_FAILURES = 6;

const NOT_CONFIGURED = "この center には GitHub App が設定されていない（center の設定 file の github.clientId と github.appSlug）";
const NO_FLOW = "接続の流れが無い（期限切れ・取り消し・center の再起動）。始めからやり直す";
const REJECTED_REASON = "GitHub が token を受け付けない（承認が取り消された等）。接続し直しが要る";

export type GithubConnectState = "waiting" | "authorized" | "expired" | "denied" | "failed";

/** installation の候補 1 件（画面に出してよい形）。 */
export interface GithubInstallationView {
  installationId: number;
  /** org（または利用者）の login。 */
  login: string;
  /** 接続として受けられるか（org で、全リポジトリが対象で、止められていない）。 */
  acceptable: boolean;
  /** 受けられない理由。 */
  reason?: string;
  /** 既にこの org の接続が在る時、その接続の id（選ぶと、id を保って更新する）。 */
  connection?: string;
}

/** 接続の流れの今の状態（秘密の値は含めない。device code は出さない）。時刻は ms。 */
export interface GithubConnectFlowView {
  flowId: string;
  state: GithubConnectState;
  /** 利用者が verificationUri で入れるコード（waiting の間だけ）。 */
  userCode?: string;
  /** 利用者が自分のブラウザで開く URL（waiting の間だけ）。 */
  verificationUri?: string;
  /** waiting = コードの期限。authorized = 流れを捨てる時刻。他 = 状態を残す期限。 */
  expiresAt: number;
  /** org へ GitHub App を入れる画面の URL。 */
  installUrl: string;
  /** 承認した GitHub の利用者の login（authorized の時）。 */
  login?: string;
  /** installation の候補（authorized の時。呼ぶたびに GitHub から読み直す）。 */
  installations?: GithubInstallationView[];
  /** expired・denied・failed の理由。 */
  message?: string;
}

/** 接続を外した結果（service の RepoDisconnectResult と同じ形）。 */
export interface GithubDisconnectResult {
  id: string;
  removed: boolean;
  /** remains = center の token を消した（GitHub の側の承認は残る）/ none = 同じ利用者の他の接続が token を使い続ける。 */
  remoteToken: "deleted" | "remains" | "none";
  message?: string;
}

export interface Github {
  provider: RepoProvider;
  /** 接続の流れを始める（device flow）。GitHub App が設定されていなければ RepoError("failed")。 */
  startConnect(): Promise<GithubConnectFlowView>;
  /** 流れの今の状態。authorized なら installation の候補を読み直して返す。 */
  connectStatus(flowId: string): Promise<GithubConnectFlowView>;
  /** 選んだ installation を接続にする（既に在る org は id を保って更新）。全部が受けられる時だけ保存する。 */
  completeConnect(flowId: string, installationIds: number[]): Promise<RepoConnectionInfo[]>;
  /** 流れを捨てる（在れば true）。 */
  cancelConnect(flowId: string): boolean;
  /** 既に在る接続と同じ GitHub の利用者で見える installation の候補（新しい device code は要らない）。installUrl = org へ GitHub App を入れる画面の URL。 */
  installations(connectionId: string): Promise<{ login: string; installUrl: string; installations: GithubInstallationView[] }>;
  /** 既に在る接続と同じ GitHub の利用者で、org を足す。 */
  addInstallations(connectionId: string, installationIds: number[]): Promise<RepoConnectionInfo[]>;
  /** 接続を外す。同じ利用者の接続が他に無ければ、center の token も消す。 */
  disconnect(id: string): Promise<GithubDisconnectResult>;
  /** 進行中の流れを全部止める。 */
  close(): void;
}

export interface GithubDeps {
  store: RepoConnectionStore;
  /** 今の GitHub App の設定（無ければ undefined）。使うたびに呼ぶ（設定 file の書き換えを拾える）。 */
  app: () => GithubAppConfig | undefined;
  log?: Logger;
  fetch?: FetchLike;
  now?: () => number;
  /** poll の間の待ち（signal で止まったら直ぐ返る）。既定は setTimeout（process の終了を止めない）。 */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  webBase?: string;
  apiBase?: string;
  maxFlows?: number;
}

interface GithubUser {
  id: number;
  login: string;
}

interface Flow {
  id: string;
  createdAt: number;
  state: GithubConnectState;
  /** waiting の間だけ持つ（device code は中に在る）。 */
  session?: GithubDeviceFlowSession;
  /** waiting の間だけ画面へ返す値。 */
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  abort: AbortController;
  user?: GithubUser;
  /** 承認した利用者の account がまだ台帳に無い間だけ、ここに持つ（接続を作る時に台帳へ移す）。 */
  tokens?: GithubTokens;
  /** 台帳に在る account（token はそこから引く）。 */
  accountId?: string;
  message?: string;
}

/** 設定 1 組に対する道具一式（設定が替わったら作り直す）。 */
interface Runtime {
  key: string;
  opts: GithubAppOptions;
  webBase: string;
  tokens: GithubTokenSource;
  provider: RepoProvider;
  device: GithubDeviceFlow;
}

const accountIdOf = (userId: number): string => `github-user-${userId}`;
const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const messageOf = (e: unknown, fallback: string): string => (e instanceof RepoError ? e.message : fallback);

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    t.unref?.();
    signal.addEventListener("abort", done);
  });

function tokensOf(secret: Record<string, unknown> | undefined): GithubTokens | undefined {
  if (!secret || typeof secret.accessToken !== "string" || secret.accessToken === "") return undefined;
  const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
  return {
    accessToken: secret.accessToken,
    accessTokenExpiresAt: num(secret.accessTokenExpiresAt),
    refreshToken: typeof secret.refreshToken === "string" && secret.refreshToken !== "" ? secret.refreshToken : null,
    refreshTokenExpiresAt: num(secret.refreshTokenExpiresAt),
  };
}

export function createGithub(deps: GithubDeps): Github {
  const { store } = deps;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const maxFlows = deps.maxFlows ?? GITHUB_MAX_FLOWS;
  const flows = new Map<string, Flow>();
  let current: Runtime | undefined;

  /** account の token の置き場（更新した組は account に 1 回だけ書く。それを指す接続が全部その組を使う）。 */
  const tokenStore = {
    loadTokens: (accountId: string): GithubTokens | undefined => tokensOf(store.accountSecretOf(accountId)),
    saveTokens(accountId: string, tokens: GithubTokens): void {
      const info = store.accounts().find((a) => a.id === accountId);
      // 更新の途中で外された account は、作り直さない（消した token を戻さない）
      if (!info) return;
      store.putAccount(info, { ...store.accountSecretOf(accountId), ...tokens });
    },
    onNeedsReauth(accountId: string, reason: string): void {
      store.markAccountNeedsReauth(accountId, reason);
    },
  };

  /** 今の設定の道具一式。設定が無ければ RepoError("failed")。 */
  function runtime(): Runtime {
    const app = deps.app();
    if (!app || !app.clientId || !app.appSlug) throw new RepoError("failed", NOT_CONFIGURED);
    const key = `${app.clientId}\n${app.appSlug}`;
    if (current?.key === key) return current;
    const opts: GithubAppOptions = {
      clientId: app.clientId,
      appSlug: app.appSlug,
      log,
      now,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.webBase !== undefined ? { webBase: deps.webBase } : {}),
      ...(deps.apiBase !== undefined ? { apiBase: deps.apiBase } : {}),
    };
    // token の出し入れの鍵は account の id（接続の id ではない）。同じ account の接続は、更新の 1 本を分け合う
    const tokens = createGithubTokenSource({ ...opts, store: tokenStore });
    const accountFor = (connectionId: string): string => {
      const a = store.accountOf(connectionId);
      if (a === undefined) throw new RepoError("no_connection", "GitHub の接続が無い");
      return a;
    };
    const provider = createGithubProvider({
      ...opts,
      getAccessToken: async (connectionId) => tokens.getAccessToken(accountFor(connectionId)),
      refreshRejected: async (connectionId, rejected) => tokens.refreshRejected(accountFor(connectionId), rejected),
      getConnection: (connectionId) => {
        const s = store.secretOf(connectionId);
        return s && typeof s.orgLogin === "string" && typeof s.installationId === "number" ? { orgLogin: s.orgLogin, installationId: s.installationId } : undefined;
      },
    });
    current = { key, opts, webBase: resolveGithubOptions(opts).webBase, tokens, provider, device: createGithubDeviceFlow(opts) };
    return current;
  }

  /** GitHub が token を断った account を、接続し直しが要る状態にする（保存の失敗では投げない）。 */
  function markRejected(accountId: string | undefined): void {
    if (accountId === undefined) return;
    try {
      store.markAccountNeedsReauth(accountId, REJECTED_REASON);
    } catch (e) {
      log(`github: account ${accountId} の状態を保存できない: ${messageOf(e, "error")}`);
    }
  }

  /** account の token で op を行う。401 は 1 回だけ更新してもう 1 度。それでも断られたら account を接続し直しの状態にする。 */
  async function withAccountToken<T>(rt: Runtime, accountId: string, op: (token: string) => Promise<T>): Promise<T> {
    try {
      const token = await rt.tokens.getAccessToken(accountId);
      try {
        return await op(token);
      } catch (e) {
        if (!(e instanceof RepoError) || e.code !== "needs_reauth") throw e;
        return await op(await rt.tokens.refreshRejected(accountId, token));
      }
    } catch (e) {
      if (e instanceof RepoError && e.code === "needs_reauth") markRejected(accountId);
      throw e;
    }
  }

  /** 接続を確かめてから provider を呼ぶ。GitHub が最後まで token を断ったら（REST の 401）、account を接続し直しの状態にする。 */
  async function guarded<T>(connectionId: string, fn: (p: RepoProvider) => Promise<T>): Promise<T> {
    const info = store.get(connectionId);
    if (!info || info.kind !== "github") throw new RepoError("no_connection", "GitHub の接続が無い");
    if (info.state === "needs-reauth") throw new RepoError("needs_reauth", `接続し直しが要る${info.reason ? `（${info.reason}）` : ""}`);
    const rt = runtime();
    try {
      return await fn(rt.provider);
    } catch (e) {
      if (e instanceof RepoError && e.code === "needs_reauth") markRejected(store.accountOf(connectionId));
      throw e;
    }
  }

  const provider: RepoProvider = {
    kind: "github",
    listRepos: (connection) => guarded(connection, (p) => p.listRepos(connection)),
    createRepo: (connection, input) => guarded(connection, (p) => p.createRepo(connection, input)),
    gitAuth: (connection, repo) => guarded(connection, (p) => p.gitAuth(connection, repo)),
  };
  store.register(provider);

  // account を指していない GitHub の接続（account を知らない古い center が file を書き戻すと、指し先も落ちる）は、
  // どの token も使えない。ok のまま見せず、接続し直しの状態にする（承認し直して同じ org を選ぶと、同じ id のまま戻る）
  for (const c of store.list()) {
    if (c.kind !== "github" || c.state !== "ok" || store.accountOf(c.id) !== undefined) continue;
    try {
      store.markNeedsReauth(c.id, "認証の記録が無い。接続し直しが要る");
    } catch (e) {
      log(`github: 接続 ${c.id} の状態を保存できない: ${messageOf(e, "error")}`);
    }
  }

  /** token の持ち主（GitHub の利用者）を確かめる。 */
  async function fetchUser(rt: Runtime, token: string): Promise<GithubUser> {
    const o = resolveGithubOptions(rt.opts);
    const what = "利用者の確認";
    const { res, body } = await apiRequest(o, token, "GET", `${o.apiBase}/user`, what);
    if (!res.ok) throw apiError(res, body, what);
    const b = body as { id?: unknown; login?: unknown } | null;
    if (!b || typeof b.id !== "number" || !Number.isSafeInteger(b.id) || typeof b.login !== "string" || b.login === "") throw new RepoError("failed", `${what}: GitHub の応答の形が想定と違う`);
    return { id: b.id, login: b.login };
  }

  /** account（承認した利用者と token の組）を台帳に置く。接続し直しの状態も ok に戻る。 */
  function saveAccount(user: GithubUser, tokens: GithubTokens): void {
    store.putAccount({ id: accountIdOf(user.id), kind: "github", label: user.login, state: "ok" }, { userId: user.id, login: user.login, ...tokens });
  }

  /** その account が台帳に在るか（account の記録だけ失われ、指す接続が残っている時も「在る」。承認し直しで直ぐ戻すため）。 */
  const accountKnown = (accountId: string): boolean => store.accounts().some((a) => a.id === accountId) || store.list().some((c) => store.accountOf(c.id) === accountId);

  /** その org の接続（同じ GitHub。login の大文字小文字は見ない。installation の id は入れ直しで替わるので使わない）。 */
  const connectionOfOrg = (rt: Runtime, login: string): RepoConnectionInfo | undefined =>
    store.list().find((c) => {
      if (c.kind !== "github" || c.baseUrl !== rt.webBase) return false;
      const s = store.secretOf(c.id);
      return typeof s?.orgLogin === "string" && sameLogin(s.orgLogin, login);
    });

  const viewOf = (rt: Runtime, c: GithubInstallationCandidate): GithubInstallationView => {
    const existing = connectionOfOrg(rt, c.login);
    return { installationId: c.installationId, login: c.login, acceptable: c.acceptable, ...(c.reason !== undefined ? { reason: c.reason } : {}), ...(existing ? { connection: existing.id } : {}) };
  };

  /** 選ばれた id を、今 GitHub から読んだ一覧で確かめる（画面から来た値は信じない）。1 つでも受けられなければ投げる。 */
  function pick(list: GithubInstallationCandidate[], installationIds: number[]): GithubInstallationCandidate[] {
    const ids = [...new Set(installationIds)];
    if (ids.length === 0) throw new RepoError("failed", "追加する org を 1 つ以上選ぶ");
    return ids.map((id) => {
      const c = list.find((x) => x.installationId === id);
      if (!c) throw new RepoError("not_found", "選んだ installation が見えない（org への install が済んでいるか確かめる）");
      assertAcceptableInstallation(c);
      return c;
    });
  }

  /** 選んだ installation を接続にする。tokens が在れば account も一緒に、1 回の書き込みで置く。 */
  function connect(rt: Runtime, accountId: string, picked: GithubInstallationCandidate[], fresh?: { user: GithubUser; tokens: GithubTokens }): RepoConnectionInfo[] {
    const ids = store.batch(() => {
      if (fresh) saveAccount(fresh.user, fresh.tokens);
      return picked.map((c) => {
        // 既に在る org は id を保つ（プロジェクトの参照を切らない）。別の利用者の物だった時は、こちらの account へ付け替える
        const id = connectionOfOrg(rt, c.login)?.id ?? `github-${randomBytes(6).toString("hex")}`;
        store.put({ id, kind: "github", label: c.login, baseUrl: rt.webBase, owners: [c.login], state: "ok" }, { orgLogin: c.login, installationId: c.installationId }, accountId);
        return id;
      });
    });
    log(`github: 接続を保存した（${ids.length} 件）account=${accountId}`);
    return ids.map((id) => store.get(id)).filter((c): c is RepoConnectionInfo => c !== undefined);
  }

  // ---- 接続の流れ ----

  function finish(flow: Flow, state: Exclude<GithubConnectState, "waiting" | "authorized">, message: string): void {
    flow.state = state;
    flow.message = message;
    flow.expiresAt = now() + GITHUB_FINISHED_TTL_MS;
    delete flow.session;
    delete flow.tokens;
    flow.abort.abort();
    log(`github: 接続の流れが終わった（${state}）`);
  }

  function drop(flow: Flow): void {
    flow.abort.abort();
    delete flow.session;
    delete flow.tokens;
    flows.delete(flow.id);
  }

  /** 期限の過ぎた流れを片付ける（timer は持たない。口が呼ばれるたびに見る）。 */
  function sweep(): void {
    const t = now();
    for (const flow of [...flows.values()]) {
      if (flow.state === "waiting") {
        if (t >= flow.expiresAt) finish(flow, "expired", "コードの期限が切れた（始めからやり直す）");
      } else if (t >= flow.expiresAt) drop(flow);
    }
  }

  async function onAuthorized(flow: Flow, rt: Runtime, tokens: GithubTokens): Promise<void> {
    let user: GithubUser;
    try {
      user = await fetchUser(rt, tokens.accessToken);
    } catch (e) {
      if (flow.state === "waiting") finish(flow, "failed", messageOf(e, "利用者の確認に失敗した"));
      return;
    }
    if (flow.state !== "waiting") return;
    const accountId = accountIdOf(user.id);
    if (accountKnown(accountId)) {
      // 既に在る利用者の承認し直し: ここで token を差し替える（その利用者の接続が全部、同じ id のまま ok に戻る）
      try {
        saveAccount(user, tokens);
      } catch (e) {
        finish(flow, "failed", messageOf(e, "token を保存できなかった"));
        return;
      }
      flow.accountId = accountId;
      log(`github: 承認し直しで account ${accountId} の token を差し替えた`);
    } else {
      flow.tokens = tokens;
    }
    flow.user = user;
    flow.state = "authorized";
    flow.expiresAt = now() + GITHUB_AUTHORIZED_TTL_MS;
    delete flow.session;
  }

  /** 承認されるまで裏で poll する（間隔は GitHub の指示に従う。slow_down で延びる）。 */
  async function pump(flow: Flow, rt: Runtime): Promise<void> {
    let failures = 0;
    while (flow.state === "waiting" && flow.session && !flow.abort.signal.aborted) {
      await sleep(flow.session.interval * 1000, flow.abort.signal);
      if (flow.state !== "waiting" || !flow.session || flow.abort.signal.aborted) return;
      let r: Awaited<ReturnType<GithubDeviceFlowSession["poll"]>>;
      try {
        r = await flow.session.poll();
        failures = 0;
      } catch (e) {
        failures += 1;
        if (failures >= MAX_POLL_FAILURES && flow.state === "waiting") finish(flow, "failed", messageOf(e, "GitHub への問い合わせに失敗した"));
        continue;
      }
      if (flow.state !== "waiting") return;
      switch (r.status) {
        case "pending":
          continue;
        case "authorized":
          await onAuthorized(flow, rt, r.tokens);
          return;
        case "expired":
          finish(flow, "expired", "コードの期限が切れた（始めからやり直す）");
          return;
        case "denied":
          finish(flow, "denied", "利用者が GitHub の承認を断った");
          return;
        case "disabled":
          finish(flow, "failed", "GitHub App の設定で device flow が有効になっていない");
          return;
      }
    }
  }

  const flowOf = (flowId: string): Flow => {
    sweep();
    const flow = flows.get(flowId);
    if (!flow) throw new RepoError("not_found", NO_FLOW);
    return flow;
  };

  /** 流れの token で op を行う（account が台帳に在ればそこから。無ければ流れの中の組）。 */
  async function withFlowToken<T>(flow: Flow, rt: Runtime, op: (token: string) => Promise<T>): Promise<T> {
    if (flow.accountId !== undefined) return withAccountToken(rt, flow.accountId, op);
    const tokens = flow.tokens;
    if (!tokens) throw new RepoError("not_found", NO_FLOW);
    try {
      return await op(tokens.accessToken);
    } catch (e) {
      // 更新はしない（まだ台帳に無い組。承認から時間が経っていない）。断られたら、始めからやり直し
      if (e instanceof RepoError && e.code === "needs_reauth") finish(flow, "failed", "GitHub が承認を受け付けなかった（始めからやり直す）");
      throw e;
    }
  }

  function baseView(flow: Flow, rt: Runtime): GithubConnectFlowView {
    return {
      flowId: flow.id,
      state: flow.state,
      ...(flow.state === "waiting" ? { userCode: flow.userCode, verificationUri: flow.verificationUri } : {}),
      expiresAt: flow.expiresAt,
      installUrl: githubInstallUrl(rt.opts),
      ...(flow.user ? { login: flow.user.login } : {}),
      ...(flow.message !== undefined ? { message: flow.message } : {}),
    };
  }

  return {
    provider,

    async startConnect() {
      const rt = runtime();
      sweep();
      const session = await rt.device.start();
      // 上限: 終わった物から、次に古い物から捨てる
      const order = [...flows.values()].sort((a, b) => Number(a.state === "waiting" || a.state === "authorized") - Number(b.state === "waiting" || b.state === "authorized") || a.createdAt - b.createdAt);
      while (flows.size >= maxFlows && order.length > 0) drop(order.shift()!);
      const flow: Flow = {
        id: randomBytes(16).toString("hex"),
        createdAt: now(),
        state: "waiting",
        session,
        userCode: session.userCode,
        verificationUri: session.verificationUri,
        expiresAt: session.expiresAt,
        abort: new AbortController(),
      };
      flows.set(flow.id, flow);
      log("github: 接続の流れを始めた（device flow）");
      void pump(flow, rt).catch(() => {
        if (flow.state === "waiting") finish(flow, "failed", "GitHub への問い合わせに失敗した");
      });
      return baseView(flow, rt);
    },

    async connectStatus(flowId) {
      const flow = flowOf(flowId);
      const rt = runtime();
      if (flow.state !== "authorized") return baseView(flow, rt);
      const list = await withFlowToken(flow, rt, (token) => listGithubInstallations(rt.opts, token));
      return { ...baseView(flow, rt), installations: list.map((c) => viewOf(rt, c)) };
    },

    async completeConnect(flowId, installationIds) {
      const flow = flowOf(flowId);
      const rt = runtime();
      if (flow.state !== "authorized" || !flow.user) throw new RepoError("failed", flow.state === "waiting" ? "まだ GitHub で承認されていない" : `接続の流れは終わっている${flow.message ? `（${flow.message}）` : ""}`);
      const user = flow.user;
      const picked = pick(await withFlowToken(flow, rt, (token) => listGithubInstallations(rt.opts, token)), installationIds);
      const accountId = accountIdOf(user.id);
      const out = connect(rt, accountId, picked, flow.tokens ? { user, tokens: flow.tokens } : undefined);
      // 以後、この流れは台帳の account の token を使う（写しを持ち続けない）
      flow.accountId = accountId;
      delete flow.tokens;
      return out;
    },

    cancelConnect(flowId) {
      const flow = flows.get(flowId);
      if (!flow) return false;
      drop(flow);
      return true;
    },

    async installations(connectionId) {
      const { rt, accountId, login } = accountOfConnection(connectionId);
      const list = await withAccountToken(rt, accountId, (token) => listGithubInstallations(rt.opts, token));
      return { login, installUrl: githubInstallUrl(rt.opts), installations: list.map((c) => viewOf(rt, c)) };
    },

    async addInstallations(connectionId, installationIds) {
      const { rt, accountId } = accountOfConnection(connectionId);
      const picked = pick(await withAccountToken(rt, accountId, (token) => listGithubInstallations(rt.opts, token)), installationIds);
      return connect(rt, accountId, picked);
    },

    async disconnect(id) {
      const info = store.get(id);
      if (!info || info.kind !== "github") throw new RepoError("no_connection", "GitHub の接続が無い");
      const accountId = store.accountOf(id);
      const shared = accountId !== undefined && store.list().some((c) => c.id !== id && store.accountOf(c.id) === accountId);
      // 台帳が、接続と、それだけが指していた account（token）を一緒に消す
      await store.remove(id);
      const install = `org への GitHub App の install は GitHub の側に残る（${info.label} の Settings → GitHub Apps で外せる）`;
      if (shared) return { id, removed: true, remoteToken: "none", message: `同じ GitHub の利用者の接続が他に在るので、token は center に残した。${install}` };
      // client secret を持たないので、GitHub の側の承認は API で取り消せない
      return { id, removed: true, remoteToken: "remains", message: `center の token は消した。GitHub の側の承認は残る（承認した利用者が GitHub の Settings → Applications → Authorized GitHub Apps で取り消せる）。${install}` };
    },

    close() {
      for (const flow of [...flows.values()]) drop(flow);
    },
  };

  /** 接続から、その account と道具一式を引く（接続し直しが要る account は断る）。 */
  function accountOfConnection(connectionId: string): { rt: Runtime; accountId: string; login: string } {
    const info = store.get(connectionId);
    const accountId = store.accountOf(connectionId);
    if (!info || info.kind !== "github" || accountId === undefined) throw new RepoError("no_connection", "GitHub の接続が無い");
    if (info.state === "needs-reauth") throw new RepoError("needs_reauth", `接続し直しが要る${info.reason ? `（${info.reason}）` : ""}`);
    const account = store.accounts().find((a) => a.id === accountId);
    if (!account) throw new RepoError("needs_reauth", "接続し直しが要る");
    return { rt: runtime(), accountId, login: account.label };
  }
}
