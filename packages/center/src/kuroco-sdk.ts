// Kuroco の利用側の入口（SDK。@kuroco/runtime の kuroco）へ渡す、Center の方針を作る（#82）。
// ここは値を作るだけ。configure・loadAgent・createAgent は呼ばない。準備側の口（kuroco-port.ts）とは別の置き場を使う。
import { isAbsolute, join } from "node:path";
import type { KurocoSdkPolicy } from "@agent-hand/bantou-agent-bridge/kuroco";

/** Kuroco の SDK の置き場（Center のデータの置き場の下。管理用 manifest と配置したエージェント。準備側の kuroco とは別）。 */
export const KUROCO_SDK_DIR = "kuroco-sdk";

/**
 * Center の方針。置き場は `<stateDir>/kuroco-sdk`。許す配布元は、聞かれた時点の実行カタログの source（origin へは SDK の設定の側が直す）。
 * 資格は渡さない。
 */
export function centerKurocoSdkPolicy(o: { stateDir: string; catalogSources: () => readonly { url: string }[]; log?: (m: string) => void }): KurocoSdkPolicy {
  if (!isAbsolute(o.stateDir)) throw new Error("kuroco sdk: stateDir は絶対パス");
  const root = join(o.stateDir, KUROCO_SDK_DIR);
  const log = o.log;
  return {
    manifestPath: join(root, "agents.json"),
    agentsDir: join(root, "agents"),
    allowedOrigins: () => o.catalogSources().map((s) => s.url),
    logger: { warn: (m: string) => log?.(`kuroco: ${m}`) },
  };
}
