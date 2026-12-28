// git へ渡す一時の認証（#225）。その git の process 1 つにだけ、環境変数で credential helper を足す。
//   - remote の URL に token を入れない。`http.extraHeader` も使わない（設計 15.1）
//   - repo/ の git の設定にも、利用者の global の設定にも書かない（`GIT_CONFIG_COUNT` は process の中だけ）
//   - 一時 file は作らない（token は別の環境変数に置き、helper の文には入れない。`GIT_TRACE` に helper の文が出ても token は出ない）
// 確かめた版: git 2.36.1（`GIT_CONFIG_COUNT` は 2.31 から）。
import { RepoError, type GitAuth } from "../contract.js";

/** token を置く環境変数の名前（helper だけが読む）。 */
export const GITHUB_GIT_TOKEN_ENV = "BANTOU_GITHUB_GIT_TOKEN";
/** GitHub が user access token での git に求める利用者名。 */
export const GITHUB_GIT_USERNAME = "x-access-token";

// `get` の時だけ答える（`store`・`erase` は何もしない = どこにも保存しない）。
const HELPER = `!f() { if test "$1" = get; then echo username=${GITHUB_GIT_USERNAME}; echo "password=$${GITHUB_GIT_TOKEN_ENV}"; fi; }; f`;

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * webBase（既定 `https://github.com`）の `<owner>/<name>` への GitAuth を作る。
 * env の中身:
 *   credential.helper=（空）          利用者の global・system の helper（keychain 等）を全部外す
 *   credential.<webBase>.helper=...   webBase の host にだけ答える helper（他の host には token を渡さない）
 *   GIT_TERMINAL_PROMPT=0             端末で聞き返さない
 *   GIT_ASKPASS=（空）                askpass（環境の GIT_ASKPASS・SSH_ASKPASS、設定の core.askPass）でも聞き返さない
 */
export function createGithubGitAuth(input: { webBase: string; owner: string; name: string; token: string }): GitAuth {
  const { webBase, owner, name, token } = input;
  if (!SAFE_NAME.test(owner) || !SAFE_NAME.test(name) || owner.startsWith(".") || name.startsWith(".")) {
    throw new RepoError("failed", "リポジトリの owner・名前に使えない文字が在る");
  }
  if (!token || /[\r\n\0]/.test(token)) throw new RepoError("failed", "git へ渡す token の形が正しくない");
  return {
    url: `${webBase}/${owner}/${name}.git`,
    env: {
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: `credential.${webBase}.helper`,
      GIT_CONFIG_VALUE_1: HELPER,
      [GITHUB_GIT_TOKEN_ENV]: token,
    },
    // 一時 file を作らないので、消す物は無い
    async dispose() {},
  };
}
