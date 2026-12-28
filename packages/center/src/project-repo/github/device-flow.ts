// GitHub App の device flow（#225。設計 16 節 D2）。client id だけで動く（client secret・戻り先の URL は要らない）。
// 利用者は verificationUri を自分のブラウザで開き、userCode を入れる。center はその間 poll で待つ。
import { RepoError } from "../contract.js";
import { resolveGithubOptions, type GithubAppOptions } from "./http.js";
import { oauthPost, parseTokens, type GithubTokens } from "./tokens.js";

/** 画面に出してよい、device flow の始まりの情報（device code は含めない）。時刻は ms、interval は秒。 */
export interface GithubDeviceFlowInfo {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  /** 次の poll までに空ける秒数。slow_down を受けると増える。 */
  interval: number;
}

/** poll 1 回の結果。 */
export type GithubDevicePollResult =
  /** まだ利用者が入れていない。interval 秒空けてからもう 1 度。 */
  | { status: "pending"; interval: number }
  /** 承認された。 */
  | { status: "authorized"; tokens: GithubTokens }
  /** コードの期限が切れた（始めからやり直し）。 */
  | { status: "expired" }
  /** 利用者が断った。 */
  | { status: "denied" }
  /** app の設定で device flow が有効になっていない。 */
  | { status: "disabled" };

/** device flow 1 回分。device code は中に持ち、外へ出さない（JSON にしても出ない）。 */
export interface GithubDeviceFlowSession extends GithubDeviceFlowInfo {
  /** 1 回だけ問い合わせる。間隔を守るのは呼ぶ側。 */
  poll(): Promise<GithubDevicePollResult>;
  /**
   * 間隔を守って、承認されるまで待つ。
   *   期限切れ → RepoError("failed")、利用者が断った → RepoError("forbidden")、device flow が無効 → RepoError("failed")。
   * signal で止めると RepoError("failed")。
   */
  waitForTokens(signal?: AbortSignal): Promise<GithubTokens>;
}

export interface GithubDeviceFlow {
  start(): Promise<GithubDeviceFlowSession>;
}

/** slow_down の応答に interval が無い時に足す秒数（GitHub の docs の決まり）。 */
const SLOW_DOWN_STEP = 5;
const DEFAULT_INTERVAL = 5;

const DISABLED_MESSAGE = "GitHub App の設定で device flow が有効になっていない";

export function createGithubDeviceFlow(options: GithubAppOptions): GithubDeviceFlow {
  const o = resolveGithubOptions(options);
  return {
    async start() {
      const reply = await oauthPost(o, "/login/device/code", { client_id: o.clientId });
      if (reply.kind === "lost") throw new RepoError("failed", "device flow を始められない: GitHub へ繋がらない・応答が読めない");
      if (reply.kind === "error") {
        if (reply.code === "device_flow_disabled") throw new RepoError("failed", DISABLED_MESSAGE);
        throw new RepoError("failed", `device flow を始められない: GitHub が断った（${reply.code}）`);
      }
      const b = reply.body;
      if (typeof b.device_code !== "string" || typeof b.user_code !== "string" || typeof b.verification_uri !== "string" || typeof b.expires_in !== "number") {
        throw new RepoError("failed", "device flow を始められない: GitHub の応答の形が想定と違う");
      }
      const deviceCode = b.device_code;
      const session: GithubDeviceFlowSession = {
        userCode: b.user_code,
        verificationUri: b.verification_uri,
        expiresAt: o.now() + b.expires_in * 1000,
        interval: typeof b.interval === "number" && b.interval > 0 ? b.interval : DEFAULT_INTERVAL,
        async poll() {
          if (o.now() >= session.expiresAt) return { status: "expired" };
          const r = await oauthPost(o, "/login/oauth/access_token", {
            client_id: o.clientId,
            device_code: deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          });
          if (r.kind === "lost") throw new RepoError("failed", "device flow の問い合わせに失敗: GitHub へ繋がらない・応答が読めない");
          if (r.kind === "ok") {
            const tokens = parseTokens(r.body, o.now());
            if (!tokens) throw new RepoError("failed", "device flow の問い合わせに失敗: GitHub の応答の形が想定と違う");
            return { status: "authorized", tokens };
          }
          switch (r.code) {
            case "authorization_pending":
              return { status: "pending", interval: session.interval };
            case "slow_down": {
              const given = r.body.interval;
              session.interval = typeof given === "number" && given > session.interval ? given : session.interval + SLOW_DOWN_STEP;
              return { status: "pending", interval: session.interval };
            }
            case "expired_token":
              return { status: "expired" };
            case "access_denied":
              return { status: "denied" };
            case "device_flow_disabled":
              return { status: "disabled" };
            default:
              throw new RepoError("failed", `device flow の問い合わせを GitHub が断った（${r.code}）`);
          }
        },
        async waitForTokens(signal) {
          for (;;) {
            if (signal?.aborted) throw new RepoError("failed", "device flow を取り消した");
            await o.sleep(session.interval * 1000);
            if (signal?.aborted) throw new RepoError("failed", "device flow を取り消した");
            const r = await session.poll();
            switch (r.status) {
              case "pending":
                continue;
              case "authorized":
                return r.tokens;
              case "expired":
                throw new RepoError("failed", "device flow のコードの期限が切れた（始めからやり直す）");
              case "denied":
                throw new RepoError("forbidden", "利用者が GitHub の承認を断った");
              case "disabled":
                throw new RepoError("failed", DISABLED_MESSAGE);
            }
          }
        },
      };
      return session;
    },
  };
}
