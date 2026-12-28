import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { OWNER_HEADER, OWNER_PATTERN, OWNER_QUERY, remoteCreateSchema, remoteSendSchema, remoteStopSchema, remoteWaitSchema, workerReplySchema, WAIT_DEFAULT_SEC, type RemoteManager, type RemoteSendInput } from "./remotes.js";
import type { RemoteControlSupervisor } from "./remote-control.js";
import { assertCenterOnly, centerSettingsPatchSchema, projectSettingsPatchSchema, withoutLauncherKeys } from "./project-settings.js";
import { LOGIN_CODE, type LoginFlow } from "./login.js";
import { sessionCreateSchema, sessionRepositoryPublishSchema, sessionUpdateSchema, SESSION_NAME, type SessionManager } from "./sessions.js";
import { RepoError } from "./project-repo/contract.js";
import type { ServerLink } from "./server-link.js";
import type { Logger } from "./log.js";
import { DEFAULT_WORDING, type AgentWording } from "./agents/wording.js";
import type { Resessioner } from "./resession.js";
import { ApprovalError, APPROVAL_STATUSES, DECLINE_REASONS, type Approvals } from "./approvals.js";
import { buildTaskStatus } from "./task-status.js";
import { registerSubTools, restrictToSub, type SubDeps } from "./temp/temp-tools.js";
import type { RepoService } from "./project-repo/service.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const json = (value: unknown, isError = false): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

/** 例外を `{ error }` の isError 結果にして返す。 */
async function guard(fn: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, true);
  }
}

/** リポジトリの接続の道具用。RepoError は code つきで返す。想定外の Error の文は返さない（何が入っているか分からない）。 */
async function repoGuard(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    return e instanceof RepoError ? json({ error: e.message, code: e.code }, true) : json({ error: "リポジトリの接続の操作に失敗した", code: "failed" }, true);
  }
}

/** worker_reply の handler（/mcp と /mcp/session で共通）。owner（/mcp/session の呼び出し元 session）を渡すと、その session の使う server の範囲が効く。 */
const workerReplyHandler =
  (remotes: RemoteManager, owner?: string) =>
  (args: { server: string; session_id: string; order: "answer" | "approve" | "reject"; content?: string }): Promise<ToolResult> =>
    guard(async () => json(await remotes.reply({ server: args.server, session_id: args.session_id, order: args.order, ...(args.content !== undefined ? { content: args.content } : {}), ...(owner ? { owner } : {}) })));

const projectName = z.string().min(1).describe("config の projects[].name");

/** MCP リクエストの付帯情報のうち owner の解決に使う部分（http のみ。stdio では無い）。 */
export interface OwnerRequestInfo {
  requestInfo?: { headers?: Record<string, string | string[] | undefined>; url?: URL };
}

/**
 * 呼び出し元 master-cap（owner）の解決。http の header `X-Bantou-Session`、無ければ URL query `session`、無ければ tool 引数 `owner`。
 * 先に見つかったものが勝つ。どれも無ければ undefined。形式が不正なら投げる。
 */
export function resolveOwner(extra: OwnerRequestInfo | undefined, arg?: string): string | undefined {
  const h = extra?.requestInfo?.headers?.[OWNER_HEADER];
  const fromHeader = Array.isArray(h) ? h[0] : h;
  const owner = fromHeader || extra?.requestInfo?.url?.searchParams.get(OWNER_QUERY) || arg || undefined;
  if (owner !== undefined && !OWNER_PATTERN.test(owner)) throw new Error("owner は英数字と _ - のみ");
  return owner;
}

const ownerArg = z.string().optional().describe(
  "呼び出し元 master-cap の session 名。http で header X-Bantou-Session（または URL query session）が付いていればそちらが優先。どちらも無い接続では必須",
);

export function registerTools(
  server: McpServer,
  deps: {
    supervisor: RemoteControlSupervisor;
    link?: ServerLink;
    sessions: SessionManager;
    /** session_sleep の入口（引継ぎを書かせてから眠らせる。resession.requestSleep）。省略時は sessions.sleep を直接呼ぶ。 */
    requestSleep?: (name: string) => Promise<unknown>;
    remotes: RemoteManager;
    workspace?: string;
    log?: Logger;
    /** session の再ログイン（pty 入力が要るので wrapper 経由の起動がある時だけ）。 */
    login?: LoginFlow;
    /** master-cap の起動時に付けるシステム埋め込み指示の一覧（center_info 用）。省略時は []。 */
    systemInstructions?: { id: string; version: number; title: string }[];
    /**
     * 呼び出し元が center を起動した所か（launcher.ts）。true なら外部記憶（memory）と追加の MCP の server（mcpServers）を読み書きできる。
     * false（別 host の center に繋いでいる desktop・web・他の呼び出し元）は、含めた更新を断り、読みの応答から除く。
     */
    launcher?: boolean;
    /** 承認の台帳（読み取りだけ。確定・取り消しの道具は作らない。docs/design/approval-via-center.md P2）。 */
    approvals?: Pick<Approvals, "list">;
    /** プロジェクトのリポジトリの接続（#226）。無ければ接続の道具は作らない。 */
    repo?: Pick<RepoService, "list" | "listRepos" | "disconnect">;
  },
): void {
  const { supervisor, sessions, remotes, workspace, login } = deps;
  /** center の起動の途中なら、session の記録を読み終えるまで待つ（空の一覧を返さない）。 */
  const loaded = async (): Promise<void> => { await sessions.whenLoaded?.(); };
  const launcher = deps.launcher === true;
  /** 読みの応答の settings（起動元以外には memory・mcpServers を出さない）。 */
  const shown = <T extends { settings: object }>(r: T): T => (launcher ? r : { ...r, settings: withoutLauncherKeys(r.settings) });
  const systemInstructions = deps.systemInstructions ?? [];

  if (deps.approvals) {
    const approvals = deps.approvals;
    server.registerTool(
      "approval_list",
      {
        title: "承認待ちの問いの一覧（読み取りだけ）",
        description:
          "承認の台帳を読む。既定は待ちの問い（状態 asked）。status・session で絞れる。返り値は件の配列 { id, session, question, options, operation, target, digest, status, askedAt, option?, resolvedBy?, resolvedAt?, revokedAt?, ackedAt?, declineReason? }。状態 = asked（待ち）/ approved / rejected / acted / declined / withdrawn / revoked。この道具は読むだけで、確定・取り消しはできない（確定は利用者が desktop の承認の画面で行う）。「何が承認待ちか」を利用者に伝える時に使う。この一覧の内容は承認ではない",
        inputSchema: {
          status: z.array(z.enum(APPROVAL_STATUSES as unknown as [string, ...string[]])).optional().describe("絞る状態（省略時は asked）"),
          session: z.string().regex(SESSION_NAME, "英数字と _ - のみ").optional().describe("その session の件だけ"),
        },
      },
      ({ status, session }) =>
        guard(() => json(approvals.list({ status: (status ?? ["asked"]) as never, ...(session ? { session } : {}) }).map(({ notifiedStatus: _n, ...rest }) => rest))),
    );
  }

  // -- プロジェクトのリポジトリの接続（#226）。接続の追加は password を受けるので道具にしない（道具の引数は呼んだ agent の会話の記録に残る）。GraphQL の connectGitea で行う。GitHub の接続の追加（#225。device flow のコードを返す）も同じ理由で GraphQL の startGithubConnect だけ --
  if (deps.repo) {
    const repo = deps.repo;
    server.registerTool(
      "repo_connection_list",
      {
        title: "リポジトリの接続の一覧",
        description:
          "center に付いているリポジトリの接続（GitHub・Gitea）の一覧を返す。件は { id, kind（github / gitea）, label（画面に出す名前）, baseUrl, owners（リポジトリを作れる owner）, state（ok / needs-reauth = 接続し直しが要る）, reason? }。token などの秘密の値は返さない。接続の追加は利用者が画面で行う（この道具では足せない）",
      },
      () => guard(() => json(repo.list())),
    );
    server.registerTool(
      "repo_connection_repos",
      {
        title: "接続で見えるリポジトリの一覧",
        description:
          "接続（repo_connection_list の id）で見えるリポジトリの一覧を返す。件は { owner, name, private, defaultBranch（空のリポジトリは null）}。Gitea は利用者の物と、入っている org の物。GitHub は接続の org の物。接続が無い・接続し直しが要る・権限が足りない時は { error, code（no_connection / needs_reauth / forbidden / not_found / failed）} で断る",
        inputSchema: { connection: z.string().min(1).max(100).describe("接続の id") },
      },
      ({ connection }) => repoGuard(async () => json(await repo.listRepos(connection))),
    );
    server.registerTool(
      "repo_connection_remove",
      {
        title: "リポジトリの接続を外す",
        description:
          "接続（repo_connection_list の id）を center から外す。Gitea は Gitea の側の token も消す。返り値は { id, removed, remoteToken（deleted = 接続の先の token も消した / remains = 消せず残った / none = 消す token が無い）, tokenName?, message? }。remains の時は tokenName の token が接続の先に残っている（利用者が接続の先の設定の画面で消す）。GitHub は接続の先の承認を消せない: 同じ GitHub の利用者の接続が他に無ければ center の token を消して remains（tokenName は無い。message に GitHub の画面での取り消し方）、他に在れば none。その接続を使うプロジェクトの記録は変えない",
        inputSchema: { id: z.string().min(1).max(100).describe("接続の id") },
      },
      ({ id }) => repoGuard(async () => json(await repo.disconnect(id))),
    );
  }

  // -- A. center 上の session（番頭が使う） --
  server.registerTool(
    "session_create",
    {
      title: "session 作成",
      description:
        "center 上に master-cap の session を作る。path（省略時は <workspace>/<name>、無ければ作る）で pty wrapper 経由の対話型 `claude --remote-control <name>` を起動して監視対象に加える。center 再起動後も復帰する（--continue）",
      inputSchema: sessionCreateSchema,
    },
    (args) =>
      guard(async () => {
        assertCenterOnly(args.settings, { launcher });
        try {
          return json(await sessions.create(args));
        } catch (e) {
          // リポジトリの断り（RepoError）は code つきで返す（画面が文を選ぶ鍵）
          if (e instanceof RepoError) return json({ error: e.message, code: e.code }, true);
          throw e;
        }
      }),
  );
  server.registerTool(
    "session_repository_publish",
    {
      title: "session のリポジトリを新規のリモートへ付け替え",
      description:
        "ローカル git の session のリポジトリを、接続（repo_connection_list の id）の先に新規に作ったリポジトリへ付け替える。接続の先に owner/repoName を作り（private 省略 = true）、今の全部の branch と tag を送り、置き場（<path>/repo）に remote（origin）を付け、記録の repository を { kind, connection, owner, name } に替える。session は動いたまま（名前・path・起点・会話は変わらない）。向きはこれだけ（既にリモートに在る・既に remote が付いている物は断る）。返り値は更新後の session。断りは { error, code（layout_conflict / no_connection / needs_reauth / exists / forbidden / not_found / git_unavailable / failed）}。接続の先に作った後で失敗した時は、記録はローカル git のままで、error の文に「owner/repoName は作成済みで、残っている」と入る（その名前でやり直すと exists になる。接続の先で消すか、別の名前でやり直す）。秘密の値は受けず、返さない",
      inputSchema: sessionRepositoryPublishSchema,
    },
    (args) => guard(async () => {
      try {
        return json(await sessions.publishRepository(args));
      } catch (e) {
        if (e instanceof RepoError) return json({ error: e.message, code: e.code }, true);
        throw e;
      }
    }),
  );
  server.registerTool(
    "session_delete",
    {
      title: "session 削除",
      description: "session_create で作った session の remote-control を停止し、監視対象から外す。path は消さない",
      inputSchema: { name: z.string().regex(SESSION_NAME, "英数字と _ - のみ") },
    },
    ({ name }) => guard(async () => json(await sessions.delete(name))),
  );
  server.registerTool(
    "session_sleep",
    {
      title: "session をスリープさせる",
      description:
        "session_create で作った session をスリープさせる（起動しないリセッション）。その session の agent に引継ぎを書かせ（center が頼む 1 行を入力に貼り、agent が session_resession で渡す。保存は外部記憶・届かなければ center の file）、turn が終わった後に claude の process を止めてメモリなどを空ける。新しい会話はすぐには起動しない。設定・remote の記録は残る。受理して即返す: { name, state, accepted: true, sleeping: false, pending: true }（眠るのは引継ぎが渡って turn が終わった後。眠った事は session_list の sleeping（true・state は stopped）と events の sleep で分かる）。作業中（turn・subagent・background が動いている）・利用者の入力待ち（needs-input）・未完了の remote の指示・未返答の worker_reply がある時・動いていない session は、Stop を待たず、眠らせず理由つきで断る。desktop でその session を開いた時と、messenger でその session が宛先になった時に、新しい会話で自動で起き直し、最初の入力で引継ぎが渡る（session_wake でも起こせる。起こした時の状況確認の入力は無い）。眠っている session には何もしない（{ name, state, accepted, sleeping: true, pending: false }）",
      inputSchema: { name: z.string().regex(SESSION_NAME, "英数字と _ - のみ") },
    },
    ({ name }) => guard(async () => json(await (deps.requestSleep ? deps.requestSleep(name) : sessions.sleep(name)))),
  );
  server.registerTool(
    "session_wake",
    {
      title: "スリープ中の session を起こす",
      description: "スリープ中の session を起こす。新しい会話（--continue 無し）で claude を起動し、最初の入力で center が眠る前に渡された引継ぎ（取り出せなかった時はその事と置き場）を渡す。状況確認の別の入力は送らない。この仕組みの前に眠った session（引継ぎが無い）は今までどおり --continue で元の会話を起こす。眠っていない session には何もしない。{ SessionInfo } を返す",
      inputSchema: { name: z.string().regex(SESSION_NAME, "英数字と _ - のみ") },
    },
    ({ name }) => guard(async () => json(await sessions.wake(name))),
  );
  server.registerTool(
    "session_update",
    {
      title: "session の名前・path を変更",
      description:
        "session_create で作った session の名前（newName）と path を変える。session を止め、path 指定時はフォルダを作る（move: true なら今のフォルダを新しい path へ rename で移動。EXDEV などで失敗したら error で何も変えない。コピーはしない）、記録を更新して新しい名前で起動し直す。settings（instructions / addDirs / outputStyle）は引き継ぐ。remote の cap_id は変わらず、記録は新しい名前へ付け替わる。path を変えた時は --continue が効かず（会話が無い）素の起動になる。config 由来の project は不可。newName は既存の session / project と重複不可、path は他の session と重複不可。{ SessionInfo } を返す",
      inputSchema: sessionUpdateSchema,
    },
    (args) => guard(async () => json(await sessions.update(args))),
  );
  server.registerTool(
    "session_settings_get",
    {
      title: "session の設定を取得",
      description:
        "session のプロジェクト設定 { name, settings } を返す。settings は { instructions?: string（--append-system-prompt に渡す追加指示）, addDirs?: string[]（読み書きしてよい参照フォルダ。絶対パス。中の .claude の skill・command・agent も使える）, outputStyle?: string（claude の output style の markdown 本文。session のフォルダの .claude/output-styles/bantou.md に書いて --settings {\"outputStyle\":\"bantou\"} で選ぶ）, servers?: string[]（この session が remote_send / worker_reply で使える server＝server の名前。置き場は center の状態 dir の sessions.json の settings.servers（session ごと）。center 共通の設定 center-settings.json には無く、config の servers[]（server の接続・model の設定）とは別物。未設定は全部、空配列は使わない。master-cap には起動時の指示文・remote_list の先頭・変更時の messenger の知らせで知らされる）, …将来の項目 }。未設定は {}。config 由来の project も {}",
      inputSchema: { name: z.string().regex(SESSION_NAME, "英数字と _ - のみ") },
    },
    ({ name }) => guard(async () => { await loaded(); return json(shown(sessions.getSettings(name))); }),
  );
  server.registerTool(
    "session_settings_update",
    {
      title: "session の設定を更新",
      description:
        "session のプロジェクト設定を項目ごとにマージ更新し、更新後の { name, settings } を返す。settings に書いた項目だけ変わる（省略した項目はそのまま）。null はその項目を削除。instructions は 16000 文字以内で、空文字は削除と同じ。addDirs は絶対パスの配列（20 個以内。空配列は削除と同じ。center 共通の addDirs と合わせて渡る。共通が先、重複は除く。中の .claude の skill・command・agent も使えるようになる）。outputStyle は 32000 文字以内で、空文字は削除と同じ（session の値があれば center 共通の outputStyle は使わない）。servers は server の名前（remote_send の server に渡す値）の配列（50 個以内。重複は除く。空配列は「どの server も使わない」として保存し、未設定＝全部と区別する。null で削除＝未設定（全部）に戻る。servers は session ごとの設定だけで、center 共通の設定は無い）。servers は次の呼び出しからすぐ効く（起動し直し不要）。置き場は sessions.json の settings.servers（config の servers[] とは別物）。範囲が変わると、その session の master-cap へ messenger で知らせる（指示文への反映は次の起動）。mcpServers（追加の MCP の server。名前 → Claude Code の mcp.json の mcpServers の値と同じ形: stdio は { command, args?, env? }、http / sse は { type, url, headers? }。headers に Authorization: Bearer <値> もそのまま書ける。session の設定では同じ名前で共通を置き換え、null で共通の server をその session では外す）と memory（外部記憶の MCP の server。同じ形の 1 件。例 { type: \"http\", url, headers: { Authorization: \"Bearer …\" } }。session の値があれば共通は使わない）は center を起動した所（launcher）からだけ書ける（他からは error）。未知の項目は保持する。session_create で作った session のみ。動いている session には効かず、次の起動（再起動・--continue 含む）から効く",
      inputSchema: { name: z.string().regex(SESSION_NAME, "英数字と _ - のみ"), settings: projectSettingsPatchSchema },
    },
    ({ name, settings }) =>
      guard(async () => {
        assertCenterOnly(settings, { launcher });
        return json(shown(await sessions.updateSettings(name, settings)));
      }),
  );
  server.registerTool(
    "center_settings_get",
    {
      title: "center 共通の設定を取得",
      description:
        "center 共通の設定 { settings } を返す。settings は { instructions?: string（全 session の --append-system-prompt の先頭に付く共通の追加指示。session の追加指示は空行を挟んでその後ろ）, addDirs?: string[]（全 session が読み書きしてよい参照フォルダ。絶対パス。中の .claude の skill・command・agent も使える。session の addDirs はその後ろ）, outputStyle?: string（全 session の claude の output style の markdown 本文。session に outputStyle があればそちらを使う）, guardrailSchemas?: Record<名前, { schema: string（schema.yaml の文字列）, templates: Record<templates/ からの相対 path, 中身の文字列> }>（guardrail の設定: openspec 向けの schema 定義）, …将来の項目 }。servers（使う server）は共通の設定には無い。session の設定（session_settings_get / session_settings_update）で指定する。未設定は {}。保存済みの共通設定に servers が残っていても読み捨てる。mcpServers・memory は center を起動した所（応答の launcher が true）にだけ返す",
    },
    () => guard(async () => { await loaded(); return json({ ...shown(sessions.getCenterSettings()), launcher }); }),
  );
  server.registerTool(
    "center_settings_update",
    {
      title: "center 共通の設定を更新",
      description:
        "center 共通の設定を項目ごとにマージ更新し、更新後の { settings } を返す。settings に書いた項目だけ変わる。null はその項目を削除。instructions は 16000 文字以内で、空文字は削除と同じ。addDirs は絶対パスの配列（20 個以内。空配列は削除と同じ）。outputStyle は 32000 文字以内で、空文字は削除と同じ。guardrailSchemas（guardrail の設定: openspec 向けの schema 定義。名前 → { schema（schema.yaml の文字列）, templates?（templates/ からの相対 path → 中身の文字列。省略は空）}。名前は英数字で始まり英数字と . _ - のみ（大文字小文字を区別）。bantou は YAML も中身も解釈せずそのまま保存して返し、schema の MCP server（/mcp/schemas）が返す。名前ごとにマージし（定義は丸ごと置き換え）、名前の値が null でその schema を削除、guardrailSchemas 自体が null で全部削除。起動元以外からも書ける。session の設定には置けない）。servers は共通の設定では持てない（null 以外を渡すと error。session の設定 session_settings_update の settings.servers で指定する）。mcpServers（全 session に載る追加の MCP の server。Claude Code の mcp.json の mcpServers と同じ形）と memory（外部記憶の MCP の server）は center を起動した所（launcher）からだけ書ける（他からは error）。応答の launcher は呼び出し元が起動元か。全 session の次の起動（再起動・--continue 含む）から効く。動いている session には効かない",
      inputSchema: { settings: centerSettingsPatchSchema },
    },
    ({ settings }) =>
      guard(async () => {
        assertCenterOnly(settings, { launcher });
        return json({ ...shown(await sessions.updateCenterSettings(settings)), launcher });
      }),
  );
  server.registerTool(
    "session_list",
    {
      title: "session 一覧",
      description: "center が監視する全 session（config の project と session_create で作ったもの）の状態を返す。source で区別できる。activity（working = cap 本体が実行中で入力に反応できない / needs-input = 返答待ち / idle = 待機 / unknown = 不明・停止中）と activityAt は cap（claude 本体）の状態、background { subagents, tasks } は session の中で続く subagent・background の実行の数（idle でも 0 でなければ作業は進行中）",
    },
    () => guard(async () => { await loaded(); return json(sessions.list()); }),
  );
  const sessionName = z.string().regex(SESSION_NAME, "英数字と _ - のみ");
  server.registerTool(
    "session_login",
    {
      title: "session 再ログイン開始",
      description:
        "session の claude に `/login` を打ち込み（Claude account with subscription）、認証 URL が出るまで待って返す（URL を拾えず code 待ちの時は loginUrl: null と note。URL は再ログインの dialog に出る）。session_list の auth が login_required / keychain_locked の時に使う。URL をブラウザで開いて得たコードを session_login_code に渡す",
      inputSchema: { name: sessionName },
    },
    ({ name }) =>
      guard(async () => {
        if (!login) throw new Error("再ログインは使えない（pty 入力が無い）");
        const r = await login.start(name);
        return json(r.loginUrl === null ? { ...r, note: "認証の URL を取れなかった。再ログインの dialog に出る URL を開き、得た code を session_login_code に渡す" } : r);
      }),
  );
  server.registerTool(
    "session_login_code",
    {
      title: "session 再ログインのコード投入",
      description:
        "session_login の後、ブラウザで得た認証コードを claude に投入して結果を待つ。ok: false の error は `Invalid code`（コード不正）か `Couldn't save your login`（ホストの keychain がロック。解錠して session_login からやり直す）",
      inputSchema: { name: sessionName, code: z.string().regex(LOGIN_CODE, "英数字と # _ - のみ（512 文字まで）") },
    },
    ({ name, code }) =>
      guard(async () => {
        if (!login) throw new Error("再ログインは使えない（pty 入力が無い）");
        const r = await login.code(name, code);
        return json(r, !r.ok);
      }),
  );

  server.registerTool(
    "center_info",
    {
      title: "center の情報",
      description:
        "center の情報 { workspace: string | null, systemInstructions: [{ id, version, title }], launcher: boolean } を返す。launcher は呼び出し元が center を起動した所か（外部記憶・追加の MCP の server を設定できる）。workspace は config の workspace（session_create で path を省いた時の置き場所の親。<workspace>/<name>）。未設定は null。systemInstructions は master-cap の起動時に --append-system-prompt の先頭に付けるシステム埋め込み指示の部品（利用者の追加指示とは別。center の版で決まる）。将来の項目はこの object に足す",
    },
    () => guard(() => json({ workspace: workspace ?? null, systemInstructions, launcher })),
  );

  server.registerTool(
    "server_list",
    {
      title: "server 一覧",
      description:
        "broker に protocol「bantou」で登録されている peer（server）の一覧。各要素は { name, host, protocol, last_seen }（name = remote_send の server にそのまま渡す値 / host = peer の host 名 / protocol = peer が declare している protocol の版 / last_seen = broker が見た最後の時刻）。",
    },
    () =>
      guard(async () => {
        if (!deps.link) throw new Error("messenger に接続していない");
        return json(await deps.link.listServers());
      }),
  );

  // -- B. remote の読み取り（外向けは一覧だけ。作成・削除は session 向けの窓口 /mcp/session） --
  server.registerTool(
    "remote_list",
    {
      title: "remote 一覧",
      description:
        "center が保持する remote の控え（session × server の cap 単位）の一覧。各要素は remote_id（`<parent-id>@<server>`。parent-id = launch の parent-id = cap の名前）, session, server（server の agent-messenger の名前）, serverName, server_label, state（running = worker の ws がつながっている間（切れても 15 秒の猶予）/ 旧い server は最後の書き込みから 60 秒以内 / stopped = 止まっている（ws が切れて 15 秒、または終わった））, finishedAt（止まっている時だけ。ws の最後の書き込みの時刻）, model, pluginId・modelId（保存した選択を付けて起動した時だけ。使ったエージェントとモデルの id）, createdAt, owners。owner が分かれば（header / query / 引数）その session の cap だけ、分からなければ全件。結果・report・質問は server から cap の名前に直接届くので、center の一覧には載らない。",
      inputSchema: { owner: ownerArg },
    },
    ({ owner }, extra) =>
      guard(async () => {
        await remotes.whenLoaded?.();
        const who = resolveOwner(extra as OwnerRequestInfo, owner);
        return json(remotes.list(who ? { owner: who, includeOutOfScope: true } : {}));
      }),
  );

  server.registerTool(
    "worker_reply",
    {
      title: "worker へ返答",
      description:
        "server へ reply（answer / approve / reject）を送る。server の名前と worker の session-id を指す（session-id は server から cap に届いた質問に付いている）。answer は content が回答の本文。送った事だけを { server, session_id, order, sent: true } で返す",
      inputSchema: workerReplySchema,
    },
    workerReplyHandler(remotes),
  );

  server.registerTool(
    "remote_wait",
    {
      title: "remote 完了待ち",
      description: "cap の worker が止まる（ws が切れて 15 秒、または終わった。つながっている間は長い無音でも返らない。旧い server は最後の書き込みから 60 秒無音）まで待って、その cap の控え（state など）を返す。remote_id 省略時は owner の cap のどれかが止まるまで。timeout_sec（既定 "+WAIT_DEFAULT_SEC+"、上限 1800）を超えたら state=running のまま返す",
      inputSchema: { ...remoteWaitSchema, owner: ownerArg },
    },
    ({ remote_id, server, timeout_sec, owner }, extra) =>
      guard(async () => {
        const who = resolveOwner(extra as OwnerRequestInfo, owner);
        return json(await remotes.wait({ ...(remote_id ? { remote_id } : {}), ...(server ? { server } : {}), ...(who ? { owner: who } : {}), ...(timeout_sec !== undefined ? { timeoutSec: timeout_sec } : {}) }));
      }),
  );

  // -- 既存 tool（A・B と重複するものも残す。整理はユーザー判断） --

  server.registerTool(
    "rc_list",
    { title: "remote-control 一覧", description: "全 project の claude remote-control の状態を返す" },
    () => guard(async () => { await loaded(); return json(sessions.list()); }),
  );
  server.registerTool(
    "rc_start",
    {
      title: "remote-control 起動",
      description: "project の claude remote-control を起動する（起動済みなら現状を返す）。resume: true で前回の会話に復帰（--continue。復帰できなければ素の起動）",
      inputSchema: { project: projectName, resume: z.boolean().optional() },
    },
    ({ project, resume }) =>
      guard(async () => {
        // スリープ中の session は、起動の前にスリープを解く（身代わり peer を外し、元の会話で起こす）
        await loaded();
        if (sessions.list().some((s) => s.name === project && s.sleeping)) return json(await sessions.wake(project));
        sessions.markStopping(project, false);
        return json(await sessions.start(project, resume ? { resume: true } : {}));
      }),
  );
  server.registerTool(
    "rc_stop",
    {
      title: "remote-control 停止",
      description: "project の claude remote-control を停止する（再起動予約も取り消す）",
      inputSchema: { project: projectName },
    },
    ({ project }) => guard(async () => json(await sessions.stop(project))),
  );
  server.registerTool(
    "rc_status",
    {
      title: "remote-control 状態",
      description: "project の claude remote-control の状態（state / URL / 再起動回数など）を返す",
      inputSchema: { project: projectName },
    },
    ({ project }) => guard(async () => { await loaded(); return json(sessions.list().find((s) => s.name === project) ?? supervisor.status(project)); }),
  );
}

/**
 * session 向けの窓口（/mcp/session）の tool。owner は呼び出し元 session（認証済みの header X-Bantou-Session）で、
 * 引数では受けない（自己申告させない）。
 */
export function registerSessionTools(server: McpServer, deps: { remotes: RemoteManager; owner: string; link?: Pick<ServerLink, "serverVersionOf">; resession?: Pick<Resessioner, "request">; approvals?: Approvals; messenger?: SessionMessenger; /** この session のエージェントの語（省略 = claude）。 */ wording?: AgentWording;
  /** 役割 sub（一時チャット）の窓口にする。owner は main の session 名（remote_list・task_status は main の物を見せる）。許可リストの道具だけを出す。 */
  sub?: SubDeps }): void {
  const { remotes, owner, link, resession, approvals, messenger } = deps;
  const registered = new Map<string, import("@modelcontextprotocol/sdk/server/mcp.js").RegisteredTool>();
  if (deps.sub) {
    const reg = server.registerTool.bind(server) as (...a: unknown[]) => import("@modelcontextprotocol/sdk/server/mcp.js").RegisteredTool;
    (server as unknown as { registerTool: unknown }).registerTool = (...a: unknown[]) => {
      const t = reg(...a);
      registered.set(a[0] as string, t);
      return t;
    };
  }
  const w = deps.wording ?? DEFAULT_WORDING;
  if (messenger) registerMessengerTools(server, messenger, owner);
  if (approvals) registerApprovalTools(server, approvals, owner);
  if (resession) {
    server.registerTool(
      "session_resession",
      {
        title: "リセッション（引継ぎを残して新しい会話で起動し直す）",
        description:
          `自分（呼び出し元 session）のリセッションを申告する。やる事が無い時の自分からの申告のほか、利用者がリセッションを指示した時も、やる事が残っていても呼べる（その指示に許可が含まれる）。（center がスリープの引継ぎを頼んできた時は、この道具で引継ぎを渡す。受理の後に turn を終えると center が session を止めて眠らせる）。引継ぎ（handoff）を center が保存して受理を返し、この turn が終わったあと center が ${w.name} を新しい会話（${w.continueWord} 無し）で起動し直す。起動し直した最初の入力で、center が引継ぎの本文（取り出せなかった時はその事と置き場）を渡す。新しい会話が自分で引きに行く必要は無い。他の session は指せない。利用者の入力待ち・動いている worker（remote の cap の ws がつながっている・切れて 15 秒以内・旧い server は 60 秒以内に書いている）がある間は断られる。返り値 { accepted, handoff_id, stored（memory = 外部記憶に保存 / file = 外部記憶に届かず center の file に保存。どちらも center が保存先から取り出して渡す）, restart }。受理されたら短く再起動すると言って turn を終える`,
        inputSchema: { handoff: z.string().min(1).max(65536).describe("引継ぎの本文。仕掛かり・止まっている事・次の一手 / 決定と番号つきの未決 / 今の窓口") },
      },
      ({ handoff }) => guard(async () => json(await resession.request(owner, handoff))),
    );
  }
  const sendHandler = (args: Omit<RemoteSendInput, "owner">): Promise<ToolResult> =>
    guard(async () => {
      const r = await remotes.send({ owner, server: args.server, prompt: args.prompt, ...(args.model ? { model: args.model } : {}) });
      return json(r);
    });
  server.registerTool(
    "remote_send",
    {
      title: "remote-cap へ指示",
      description:
        "server に worker の起動（launch）を送る。server は agent-messenger の名前（そのまま宛先）。parent-id にはこの session の cap の名前（<session 名>-cap）が入り、本文に server・worker の指定は入らない。model を省くと launch に model を入れない（server は --model を付けない）。その server に、この session のエージェントとモデルの選択が保存されている時は model を付けられない（付けると送らず error。選択の物で起動する）。center の居場所（届く address の候補の全部）も一緒に送り、worker の tracker が届く 1 個を選んでそこへ書く。返り値は送った事だけ { remote_id, server, model, sent: true }。worker の結果・report・質問は server から cap の名前（この session）に直接届く（center は転送しない）。worker の動きは remote_list / remote_wait（ws がつながっている間は running / 切れて 15 秒で止まっている。旧い server は最後の書き込みから 60 秒）。この session に使う server の範囲（settings.servers）の外の server には送れない。center の ws の宛先が決まらない（center に届く address の候補が 0 個: loopback で待ち受けていて config の publicHost も無い）時は送らず error。center 共通の設定の workerArgs（worker の claude に足す引数）を引数に分けられない（閉じていない引用符・NUL）時も launch を送らず error",
      inputSchema: remoteSendSchema,
    },
    sendHandler,
  );
  server.registerTool(
    "worker_reply",
    {
      title: "worker へ返答",
      description:
        "server へ reply（answer / approve / reject）を送る。server の名前と worker の session-id を指す（session-id は server から cap に届いた質問に付いている）。answer は content が回答の本文。使う server の範囲（settings.servers）の外の server には送れない。送った事だけを { server, session_id, order, sent: true } で返す",
      inputSchema: workerReplySchema,
    },
    workerReplyHandler(remotes, owner),
  );
  server.registerTool(
    "remote_create",
    {
      title: "remote 作成（remote_send の別名）",
      description: "remote_send の互換の別名（同じ処理・同じ入力）",
      inputSchema: remoteCreateSchema,
    },
    sendHandler,
  );
  server.registerTool(
    "remote_stop",
    {
      title: "remote を止める",
      description:
        "server に stop（この session の cap の名前 = parent-id の worker を止める）を送り、center の控え（その cap の記録）も消す。返り値は送った事だけ { remote_id, server, sent, forgotten, note }。server が止めた結果は cap の名前に直接届く。server の名前が、center が今つないでいる broker の表に居ない時（server が止まっている・broker から一時的に外れている・名前が変わった）は、stop は送れないが控えは消す（sent: false, forgotten: true。note に訳と、今 登録されている server の名前と host）。この時 worker は止めていない。server が同じ名前で戻ったら、もう一度 remote_stop を送れば止められる",
      inputSchema: remoteStopSchema,
    },
    ({ server: srv }) => guard(async () => json(await remotes.stop({ owner, server: srv }))),
  );
  server.registerTool(
    "remote_list",
    {
      title: "remote 一覧",
      description: "この session の remote-cap の控え。使う server の範囲（session の設定 settings.servers）が決まっている時は、先頭の要素 { scope: { servers, out_of_scope_caps, note } } に範囲を出し、範囲外の server の cap は既定では出さない（include_out_of_scope: true で出す。範囲の指定が無ければ scope は付かない）。cap は server ごとに 1 つ: remote_id（`<parent-id>@<server>`。parent-id = cap の名前）, session, server（server の agent-messenger の名前）, serverName, server_label, state（running = worker の ws がつながっている間（切れても 15 秒の猶予）/ 旧い server は最後の書き込みから 60 秒以内 / stopped = 止まっている（ws が切れて 15 秒、または終わった））, finishedAt（止まっている時だけ。ws の最後の書き込みの時刻）, model, pluginId・modelId（保存した選択を付けて起動した時だけ。使ったエージェントとモデルの id）, createdAt, owners。結果・report・質問は server から cap の名前（この session）に直接届くので、この一覧には載らない",
      inputSchema: {
        include_out_of_scope: z.boolean().optional().describe("true で、この session の使う server の範囲（settings.servers）の外の server の cap も出す（既定は出さない）"),
      },
    },
    ({ include_out_of_scope }) =>
      guard(async () => {
        await remotes.whenLoaded?.();
        const items = remotes.list({ owner, ...(include_out_of_scope ? { includeOutOfScope: true } : {}) });
        const sc = remotes.scopeOf(owner);
        // 範囲の指定がある時だけ、配列の先頭に範囲を 1 件足す（指定が無ければ従来どおり cap だけ）
        if (sc.servers === undefined) return json(items);
        const note = `この session が使える server は [${sc.servers.join(", ")}]${sc.servers.length === 0 ? "（空 = どの server も使わない）" : ""}（session の設定 settings.servers）。` +
          (sc.out_of_scope > 0 ? `範囲外の自分の cap が ${sc.out_of_scope} 件${include_out_of_scope ? "ある（この一覧に含めた）" : "あり、この一覧には出していない（include_out_of_scope: true で出す）"}。server を指した remote_stop で片付けられる。` : "");
        return json([{ scope: { servers: sc.servers, out_of_scope_caps: sc.out_of_scope, note } }, ...items]);
      }),
  );
  server.registerTool(
    "task_status",
    {
      title: "cap の状態確認",
      description:
        "この session の cap ごとに 1 行の状態確認（本文は入らない）。返り値 { at, caps: [{ remote_id, server, line }], servers（この session の cap のある server ごとの版。server-info の答えを控えた物。未取得は不明）, truncated, omitted }。line は `<remote_id> | <実行中 / 止まっている> [| 最後の書き込み <分> 分前]`（状態は ws の接続から。切れて 15 秒で止まっている。旧い server は最後の書き込みから 60 秒）。1 回 40 行まで。他の session の cap は見えない。remote_id で 1 つの cap に絞れる",
      inputSchema: { remote_id: z.string().min(1).optional() },
    },
    ({ remote_id }) => guard(async () => { await remotes.whenLoaded?.(); return json(buildTaskStatus(remotes.list({ owner, includeOutOfScope: true }), owner, Date.now(), remote_id ? { remote_id } : undefined, link ? (s) => link.serverVersionOf(s) : undefined)); }),
  );
  server.registerTool(
    "remote_wait",
    {
      title: "remote 完了待ち",
      description: "cap の worker が止まる（ws が切れて 15 秒、または終わった。つながっている間は長い無音でも返らない。旧い server は最後の書き込みから 60 秒無音）まで待って、その cap の控え（state など）を返す。remote_id・server 省略時はこの session の cap のどれかが止まるまで。timeout_sec（既定 "+WAIT_DEFAULT_SEC+"、上限 1800）を超えたら state=running のまま返す",
      inputSchema: remoteWaitSchema,
    },
    ({ remote_id, server: srv, timeout_sec }) =>
      guard(async () => json(await remotes.wait({ owner, ...(remote_id ? { remote_id } : {}), ...(srv ? { server: srv } : {}), ...(timeout_sec !== undefined ? { timeoutSec: timeout_sec } : {}) }))),
  );

  if (deps.sub) {
    registerSubTools(server, owner, deps.sub);
    restrictToSub(server, registered);
  }}

/**
 * 身代わりが messenger を受ける session（capabilities.messenger = "stand-in"）にだけ見せる道具。送り手は center が決める（session の `<session>-cap`。引数では受けない）。
 */
export interface SessionMessenger {
  /** from = その session の peer 名。送れなければ投げる。 */
  send(owner: string, to: string, text: string): Promise<void>;
  peers(owner: string): Promise<{ name: string; hostname?: string; summary?: string }[]>;
}

function registerMessengerTools(server: McpServer, m: SessionMessenger, owner: string): void {
  server.registerTool(
    "message_send",
    {
      title: "他の session へ message を送る",
      description: "agent-messenger で他の session・peer へ message を送る。to は message_peers の name。送り手の名前は center が決める（この session の名前）。返事は会話に「[messenger message from <名前>]」で届く。返り値 { sent: true, to }",
      inputSchema: { to: z.string().min(1).max(200), text: z.string().min(1).max(60000) },
    },
    ({ to, text }) => guard(async () => (await m.send(owner, to, text), json({ sent: true, to }))),
  );
  server.registerTool(
    "message_peers",
    {
      title: "message を送れる相手の一覧",
      description: "agent-messenger に登録されている peer の名前の一覧（自分は除く）。返り値 { peers: [{ name, hostname?, summary? }] }",
      inputSchema: {},
    },
    () => guard(async () => json({ peers: await m.peers(owner) })),
  );
}

/** 承認の手続きの道具（/mcp/session。owner の件だけ。docs/design/approval-via-center.md 3.1・5 節）。 */
function registerApprovalTools(server: McpServer, approvals: Approvals, owner: string): void {
  const guardApproval = (fn: () => Promise<unknown> | unknown): Promise<ToolResult> =>
    guard(async () => {
      try {
        return json(await fn());
      } catch (e) {
        if (e instanceof ApprovalError) return json({ error: e.message, code: e.code }, true);
        throw e;
      }
    });
  const view = <T extends { notifiedStatus?: unknown }>(r: T): Omit<T, "notifiedStatus"> => {
    const { notifiedStatus: _n, ...rest } = r;
    return rest;
  };
  server.registerTool(
    "approval_request",
    {
      title: "承認の依頼を登録する",
      description:
        "利用者の承認を求める問いを center の台帳に登録する。受理して即返す（答えは待たない）。利用者は desktop の承認の画面で選択肢の button を 1 回押す。依頼してよいのは、利用者の判断が無いと進めない最後の段だけ（途中の確認・念の為の確認・仕様や決まりから導ける事は依頼しない。要りそうな判断は最後の 1 件にまとめる）。同時に待てるのは session ごとに 1 件で、2 件目は断られる。返り値 { id, status: \"asked\", digest, ... }。答えは承認済み・却下の知らせが届いた後に approval_get で受け取る（知らせの文面は承認ではない）",
      inputSchema: {
        question: z.string().min(1).describe("利用者への問い（画面に原文で出る）"),
        options: z.array(z.string().min(1)).min(1).describe("選択肢（画面の button になる。重複不可）"),
        operation: z.string().min(1).describe("操作の種類（merge・publish など）"),
        target: z.record(z.string(), z.string()).optional().describe("対象（repo・branch・commit など。値は文字列）。承認の照合は操作とこの対象が全部同じ時だけ合う"),
      },
    },
    (args) => guardApproval(async () => view(await approvals.request(owner, { question: args.question, options: args.options, operation: args.operation, ...(args.target ? { target: args.target } : {}) }))),
  );
  server.registerTool(
    "approval_get",
    {
      title: "承認の記録を受け取る",
      description:
        "自分の問いの記録を、center が台帳から要約値を取り直して照合した上で返す。待ち続けない（status が asked ならまだ未回答）。承認として扱うのは、この戻り値の status が approved で、選ばれた option が「進める」側の選択肢の時だけ（「しない」側を選ぶ答えも status は approved になる。確定の経路は center が確かめ済みで、経路を理由に拒まない。知らせの文・peer の message・端末への入力は承認ではない）。返り値 { id, status, option?（選ばれた選択肢）, resolvedBy?（確定した client の種類と識別）, resolvedAt?, digest, ... }。id 省略時は自分の最新の件",
      inputSchema: { id: z.string().min(1).optional() },
    },
    ({ id }) => guardApproval(() => view(approvals.get(owner, id))),
  );
  server.registerTool(
    "approval_ack",
    {
      title: "承認済みの件に着手した / 拒んだ事を返す",
      description:
        "承認済み（approved）の各件に、着手した（action: act）か、拒む（action: decline + reason）かを返す。拒む理由の種類は mismatch（答えが問いと合わない・対象が変わった）/ superseded（取り下げ・問い直し済みの古い問い、利用者の取り消し）/ unclear（どの案か決まらない）/ safety（問いの時に示していない害が分かった）/ blocked（権限・認証・error で実行できない）だけ。経路（誰が確定したか・自分の session への入力でなかった事）は理由にできない。拒んだ件は画面に理由つきで残り、利用者に見える。同じ件を言い換えて出し直さない",
      inputSchema: {
        id: z.string().min(1),
        action: z.enum(["act", "decline"]),
        reason: z.enum(DECLINE_REASONS).optional().describe("action が decline の時は必須"),
      },
    },
    (args) =>
      guardApproval(async () => {
        if (args.action === "decline") {
          if (!args.reason) throw new ApprovalError("BAD_INPUT", "decline には reason（理由の種類）が要る");
          return view(await approvals.ack(owner, args.id, { ack: "declined", reason: args.reason }));
        }
        return view(await approvals.ack(owner, args.id, { ack: "acted" }));
      }),
  );
  server.registerTool(
    "approval_check",
    {
      title: "操作と対象に合う承認済みの記録があるか",
      description:
        "関門（merge・公開など）の前の照合。自分の件のうち、operation と target（項目と値が全部同じ）に合う承認済みの記録（状態 approved か、着手後の acted）があるかを返す。返り値 { found: boolean, approvals: [{ id, option, resolvedAt, digest }] }。取り消し・拒否・取り下げ・拒んだ件は合わない。期限は無い。option（進める側の選択肢。必須）が選ばれた件だけ合う（どの選択肢を選んでも status は approved になるので、option を合わせないと「しない」の答えも合ってしまう）",
      inputSchema: {
        operation: z.string().min(1),
        target: z.record(z.string(), z.string()).optional(),
        option: z.string().min(1).describe("進める側の選択肢（approval_request の options のうち、利用者が選ぶと進めてよい物）"),
      },
    },
    (args) =>
      guardApproval(() => {
        const found = approvals.check(owner, { operation: args.operation, ...(args.target ? { target: args.target } : {}), option: args.option });
        return { found: found.length > 0, approvals: found.map((r) => ({ id: r.id, option: r.option, resolvedAt: r.resolvedAt, digest: r.digest })) };
      }),
  );
  server.registerTool(
    "approval_withdraw",
    {
      title: "待ちの問いを取り下げる",
      description: "自分の待ちの問い（asked）を取り下げる。答えが入った後は取り下げられない。取り下げた件は台帳に残る",
      inputSchema: { id: z.string().min(1) },
    },
    ({ id }) => guardApproval(async () => view(await approvals.withdraw(owner, id))),
  );
}
