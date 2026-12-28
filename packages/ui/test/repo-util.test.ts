// The texts and choices of the repository screens (docs/design/project-repository.md 3.3・4), and the create documents with the
// repository choice. Pure: nothing is sent.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mCreateSession, mCreateSessionWithAgentId } from "../api/graphql-docs";
import { createGraphqlClient, GraphqlError } from "../api/graphql-client";
import {
  connectionStateText,
  disconnectResultText,
  filterRepoRows,
  giteaConnectedText,
  githubFlowText,
  githubPollMs,
  M_CONNECT_GITEA,
  mergeRepoRows,
  migrationBlockedTip,
  migrationNote,
  publishBlock,
  publishConfirmLines,
  publishTargets,
  otpError,
  repoChoiceOf,
  repoErrorText,
  repoRefusalText,
  repoSupport,
  repositoryLines,
  repoTargets,
  secretSafeErrorText,
  type RepoConnection,
} from "../api/repo-util";

const gitea: RepoConnection = { id: "g1", kind: "gitea", label: "alice@gitea.example.com", baseUrl: "https://gitea.example.com", owners: ["alice", "team"], state: "ok", reason: null };
const github: RepoConnection = { id: "h1", kind: "github", label: "acme", baseUrl: "https://github.com", owners: ["acme"], state: "needs-reauth", reason: "token の期限が切れた" };
const refusal = (message: string, repoCode: string) => new GraphqlError(message, "OPERATION_FAILED", 200, { repoCode });

describe("repository connections: texts", () => {
  test("a refusal keeps the center's sentence; needs_reauth / no_connection say what to do", () => {
    assert.equal(repoErrorText(refusal("同じ名前のリポジトリが在る", "exists")), "同じ名前のリポジトリが在る");
    assert.equal(repoErrorText(refusal("token が効かない", "needs_reauth")), "接続し直しが要る（token が効かない）。center の設定 → リポジトリ で接続し直す");
    assert.equal(repoErrorText(refusal("接続し直しが要る（期限切れ）", "needs_reauth")), "接続し直しが要る（期限切れ）。center の設定 → リポジトリ で接続し直す");
    assert.match(repoErrorText(refusal("接続が無い", "no_connection")), /^選んだ接続が無い/);
    assert.equal(repoErrorText(new Error("OPERATION_FAILED: GitHub App が設定されていない")), "GitHub App が設定されていない");
    // not about the repository: the create dialog uses its own text
    assert.equal(repoRefusalText(new Error("既に在る名前")), null);
    assert.equal(repoRefusalText(refusal("git が無い", "git_unavailable")), "git が無い");
  });

  test("the client reads extensions.repoCode", async () => {
    const client = createGraphqlClient({
      target: async () => ({ url: "http://center/graphql", headers: {} }),
      fetch: (async () => new Response(JSON.stringify({ errors: [{ message: "接続し直しが要る", extensions: { code: "OPERATION_FAILED", repoCode: "needs_reauth" } }] }), { status: 200 })) as typeof fetch,
    });
    await assert.rejects(client.request("query Q { repoConnections { id } }"), (e: unknown) => e instanceof GraphqlError && e.repoCode === "needs_reauth" && e.code === "OPERATION_FAILED");
  });

  test("an error that carries the password or the code is not shown", () => {
    assert.equal(secretSafeErrorText(new Error("ID・パスワードが違う"), ["hunter2", ""]), "ID・パスワードが違う");
    assert.equal(secretSafeErrorText(new Error("bad password hunter2"), ["hunter2", ""]), "接続できなかった");
    assert.equal(secretSafeErrorText(new Error("code 123456 rejected"), ["hunter2", "123456"]), "接続できなかった");
    // the password is a variable of the document, never a part of it
    assert.ok(M_CONNECT_GITEA.includes("password: $password") && M_CONNECT_GITEA.includes("otp: $otp"));
  });

  test("the state of a connection, and what a connect / removal did", () => {
    assert.equal(connectionStateText(gitea), "接続済み");
    assert.equal(connectionStateText(github), "接続し直しが要る: token の期限が切れた");
    assert.equal(giteaConnectedText({ connection: gitea, remainingToken: null, message: null }), "「alice@gitea.example.com」を接続した");
    assert.match(giteaConnectedText({ connection: gitea, remainingToken: "bantou-old", message: "Gitea の設定で消す" }), /前の token「bantou-old」は Gitea の側に残っている。Gitea の設定で消す/);
    assert.match(disconnectResultText(gitea, { id: "g1", removed: true, remoteToken: "deleted", tokenName: null, message: null }), /Gitea の側の token も消した/);
    assert.match(disconnectResultText(gitea, { id: "g1", removed: true, remoteToken: "remains", tokenName: "bantou-1", message: "Gitea の画面で消す" }), /token「bantou-1」は消せずに残っている\nGitea の画面で消す/);
    assert.match(disconnectResultText(github, { id: "h1", removed: true, remoteToken: "remains", tokenName: null, message: "GitHub の Settings で取り消す" }), /GitHub の側の承認は残っている\nGitHub の Settings で取り消す/);
    assert.match(disconnectResultText(github, { id: "h1", removed: true, remoteToken: "none", tokenName: null, message: null }), /center の token は残した/);
    assert.match(disconnectResultText(gitea, { id: "g1", removed: false, remoteToken: "none", tokenName: null, message: null }), /既に外されていた/);
  });

  test("the TOTP code is optional, 6 digits", () => {
    assert.equal(otpError(""), null);
    assert.equal(otpError("123456"), null);
    assert.equal(otpError("12345"), "コードは 6 桁の数字");
    assert.equal(otpError("12345a"), "コードは 6 桁の数字");
  });

  test("the GitHub flow's line, and its interval", () => {
    assert.equal(githubFlowText({ state: "waiting", message: null, login: null }), "GitHub での承認を待っている");
    assert.equal(githubFlowText({ state: "authorized", message: null, login: "alice" }), "GitHub の利用者 alice で承認された");
    assert.equal(githubFlowText({ state: "failed", message: "GitHub へ繋がらない", login: null }), "GitHub へ繋がらない");
    assert.equal(githubPollMs(false), 3_000);
    assert.equal(githubPollMs(true), 10_000);
  });

  test("what is known about a center is kept per URL and forgotten on reset", () => {
    repoSupport.reset();
    assert.equal(repoSupport.get("a"), undefined);
    repoSupport.set("a", false);
    repoSupport.set("b", true);
    assert.equal(repoSupport.get("a"), false);
    assert.equal(repoSupport.get("b"), true);
    repoSupport.reset();
    assert.equal(repoSupport.get("a"), undefined);
  });

  test("the migration field is known apart from the connections (a center may have one and not the other)", () => {
    repoSupport.reset();
    repoSupport.set("a", true);
    repoSupport.setMigration("a", false);
    assert.equal(repoSupport.get("a"), true);
    assert.equal(repoSupport.migration("a"), false);
    assert.equal(repoSupport.migration("b"), undefined);
    repoSupport.reset();
    assert.equal(repoSupport.migration("a"), undefined);
  });
});

describe("付け替え and the move to the new layout", () => {
  test("only the owners of a connection that is fine are destinations", () => {
    assert.deepEqual(publishTargets([gitea, github]).map((t) => t.label), ["Gitea alice@gitea.example.com / alice", "Gitea alice@gitea.example.com / team"]);
    assert.deepEqual(publishTargets([github]), []);
  });

  test("a destination and a name are needed; the confirm says where, what happens and that it cannot be undone here", () => {
    const [target] = publishTargets([gitea]);
    assert.equal(publishBlock({ target: null, repoName: "web" }), "付け替え先を選ぶ");
    assert.equal(publishBlock({ target: target!, repoName: "  " }), "リポジトリの名前を入れる");
    assert.equal(publishBlock({ target: target!, repoName: "web" }), null);
    const c = publishConfirmLines({ target: target!, repoName: " web ", private: true });
    assert.equal(c.head, "Gitea alice@gitea.example.com / alice/web（private）へ付け替えますか");
    assert.match(c.lines.join("\n"), /新しいリポジトリを作り、今の全部の branch と tag を送る/);
    assert.match(c.lines.join("\n"), /名前・フォルダ・会話は変わらない/);
    assert.match(c.lines.join("\n"), /元（ローカル git）へ戻せない/);
    assert.match(publishConfirmLines({ target: target!, repoName: "web", private: false }).head, /（public）/);
  });

  test("prepared is a plain note, blocked a warning with the center's reason; the list marks only blocked", () => {
    assert.equal(migrationNote(null), null);
    assert.deepEqual(migrationNote({ state: "prepared", reason: null }), { warn: false, text: "この session は、次に手が空いた時のリセッションで新しい配置（repo/ 起点）へ移る", sub: null });
    const b = migrationNote({ state: "blocked", reason: "repo という名前が既に在る" });
    assert.equal(b?.warn, true);
    assert.equal(b?.text, "新しい配置（repo/ 起点）へ移せていない: repo という名前が既に在る");
    assert.equal(migrationNote({ state: "other", reason: null }), null);
    assert.equal(migrationBlockedTip({ state: "prepared", reason: null }), null);
    assert.equal(migrationBlockedTip({ state: "blocked", reason: "git が無い" }), "新しい配置へ移せていない: git が無い");
    assert.equal(migrationBlockedTip(undefined), null);
  });
});

describe("repository choice of the create dialog", () => {
  const rows = mergeRepoRows([
    { connection: gitea, repos: [{ owner: "team", name: "web", private: true, defaultBranch: "main" }, { owner: "alice", name: "notes", private: false, defaultBranch: null }] },
    { connection: { ...github, state: "ok" }, repos: [{ owner: "acme", name: "web", private: true, defaultBranch: "main" }] },
  ]);

  test("every connection's repositories are one list, narrowed by each word", () => {
    assert.deepEqual(rows.map((r) => `${r.connection}:${r.owner}/${r.name}`), ["g1:alice/notes", "g1:team/web", "h1:acme/web"]);
    assert.deepEqual(filterRepoRows(rows, "WEB").map((r) => r.owner), ["team", "acme"]);
    assert.deepEqual(filterRepoRows(rows, "web acme").map((r) => r.owner), ["acme"]);
    assert.deepEqual(filterRepoRows(rows, "gitea.example").length, 2);
    assert.equal(filterRepoRows(rows, "  ").length, 3);
  });

  test("a new repository goes to an owner of a connection; one that needs a new login cannot be chosen", () => {
    const t = repoTargets([gitea, github]);
    assert.deepEqual(t.map((x) => [x.connection, x.owner, x.disabled]), [["g1", "alice", false], ["g1", "team", false], ["h1", "acme", true]]);
    assert.equal(t[2]!.description, "接続し直しが要る: token の期限が切れた");
    assert.equal(t[0]!.label, "Gitea alice@gitea.example.com / alice");
  });

  test("local always works; 既存 / 新規 need a connection and a choice", () => {
    const none = { connections: 0, picked: null, target: null, newName: "s1", private: true };
    assert.deepEqual(repoChoiceOf("local", none), { block: null, choice: { mode: "local" } });
    assert.match(repoChoiceOf("existing", none).block ?? "", /接続が無い/);
    assert.match(repoChoiceOf("new", none).block ?? "", /接続が無い/);
    const some = { ...none, connections: 2 };
    assert.equal(repoChoiceOf("existing", some).block, "リポジトリを選ぶと作成できる");
    assert.deepEqual(repoChoiceOf("existing", { ...some, picked: rows[1]! }), { block: null, choice: { mode: "existing", connection: "g1", owner: "team", name: "web" } });
    assert.equal(repoChoiceOf("new", some).block, "作る先を選ぶと作成できる");
    const target = repoTargets([gitea])[1]!;
    assert.equal(repoChoiceOf("new", { ...some, target, newName: " " }).block, "リポジトリの名前を入れると作成できる");
    assert.deepEqual(repoChoiceOf("new", { ...some, target, newName: " s1 " }), { block: null, choice: { mode: "new", connection: "g1", owner: "team", name: "s1", private: true } });
  });

  test("the create documents name the repository only when it is asked for", () => {
    for (const d of [mCreateSession(undefined, false), mCreateSession(undefined, true), mCreateSessionWithAgentId(undefined, true), mCreateSessionWithAgentId()]) assert.ok(!/repository/.test(d), d.slice(0, 120));
    for (const d of [mCreateSession(undefined, false, true), mCreateSession(undefined, true, true), mCreateSessionWithAgentId(undefined, true, true), mCreateSessionWithAgentId(undefined, false, true)]) {
      assert.ok(d.includes("$repository: RepositoryChoiceInput") && d.includes("repository: $repository"), d.slice(0, 160));
    }
  });

  test("the project settings' lines: local, a remote one with its connection, and a connection that is gone", () => {
    assert.deepEqual(repositoryLines({ layout: 1, ref: { kind: "local", connection: null, owner: null, name: null } }, null), { kind: "ローカル git", connection: null, repo: null });
    const remote = { layout: 1, ref: { kind: "gitea", connection: "g1", owner: "team", name: "web" } };
    assert.deepEqual(repositoryLines(remote, [gitea]), { kind: "Gitea", connection: "alice@gitea.example.com", repo: "team/web" });
    assert.deepEqual(repositoryLines(remote, []), { kind: "Gitea", connection: "（接続が外されている）", repo: "team/web" });
    assert.deepEqual(repositoryLines(remote, null), { kind: "Gitea", connection: null, repo: "team/web" });
  });
});
