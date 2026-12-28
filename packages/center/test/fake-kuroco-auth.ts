// 認証つきの agent の fixture（#143。暫定の契約: src/kuroco-auth.ts）。test 専用（src からは import しない）。
// 公式 SDK 0.1.0-rc.2 の AgentInfo に auth は無いので、ここで足して KurocoPort の agents の形に載せる。
// 秘密・URL・code に見立てた値は SECRET の 1 語だけ。照会の結果・log にこの語が出ない事を test が確かめる。
import type { AgentInfo, KurocoPort } from "../src/kuroco-port.ts";
import type { AuthSchema, AuthStatus } from "../src/kuroco-auth.ts";
import { AGENT } from "./fake-kuroco.ts";

/** 秘密に見立てた語（照会の結果・log に出てはいけない）。 */
export const SECRET = "s3cr3t-fixture-value";

export const FORM: AuthSchema = { methods: [{ kind: "form", id: "api-key", label: "API キー", fields: [{ key: "apiKey", label: "キー", type: "string", required: true, secret: true }] }] };
export const OAUTH: AuthSchema = { methods: [{ kind: "oauth", id: "browser", label: "ブラウザでログイン" }] };
export const DEVICE: AuthSchema = { methods: [{ kind: "deviceCode", id: "device", label: "デバイスコード" }] };
/** 方式が 3 種とも在る plugin。 */
export const ALL: AuthSchema = { methods: [...OAUTH.methods, ...DEVICE.methods, ...FORM.methods] };

/** status() の振る舞い: 状態の名前、または投げる値・返す値を作る関数。 */
export type StatusPlan = AuthStatus["state"] | (() => unknown);

/** 認証つきの agent。calls は status() が呼ばれた回数。plan を替えると次の status() から変わる（認証の後の読み直し）。 */
export function authAgent(schema: unknown, plan: StatusPlan = "unconfigured"): { info: AgentInfo; calls: { status: number }; set(p: StatusPlan): void } {
  const calls = { status: 0 };
  let cur = plan;
  const auth = {
    schema,
    async status(): Promise<unknown> {
      calls.status++;
      return typeof cur === "function" ? cur() : { state: cur };
    },
  };
  return { info: { ...AGENT, auth } as AgentInfo, calls, set(p) { cur = p; } };
}

/** agents だけの口（照会は loadAgent を使わない）。 */
export const agentsPort = (agents: Record<string, unknown>): Pick<KurocoPort, "agents"> => ({ agents: agents as KurocoPort["agents"] });
