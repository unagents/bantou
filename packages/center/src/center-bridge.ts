import type { CliArgs } from "./args.js";
import type { HttpOptions } from "./http-context.js";
import type { Logger } from "./log.js";

/**
 * 入口（src/cli.ts）と Nitro（.output。server/plugins/center.ts）の間の受け渡し。
 * 入口と .output は別々に bundle される（同じ src の module の写しが 2 つある）ので、module の import ではなく、
 * process で 1 つの Symbol.for の key で globalThis に置いた物だけで話す。
 */
export const NITRO_BRIDGE_KEY = Symbol.for("bantou.center.nitro");

/** daemon が入口へ渡す、終了に要る物（signal は入口が受ける）。 */
export interface DaemonControls {
  /** daemon の log（center.log にも書く）。 */
  log: Logger;
  /** 強制終了の timer の長さの元（stopGraceMs。入口が HARD_EXIT_MARGIN_MS を足す）。 */
  stopGraceMs: number;
  /** 残っている子に signal を同期で送る（強制終了と exit の時の最後の砦）。 */
  killAllSync(signal: NodeJS.Signals): void;
  /** daemon の後始末（順は shutdown.ts の closeDaemonParts）。最初の失敗を投げる。 */
  close(): Promise<void>;
}

/** 入口が daemon（Nitro の plugin）へ渡す物。 */
export interface EntrySide {
  args: CliArgs;
  /** 組になる server の版（pair.ts。入口の位置から packages/server/package.json を読む。.output の中からは読めない）。 */
  pairServerVersion(warn: Logger): string | undefined;
  /** http の待受を入口の node:http の server で始める。close は口の後始末だけ（server は入口が終了の最後に閉じる）。 */
  listen(opts: HttpOptions): Promise<{ port: number; close(): Promise<void> }>;
  /** 終了に要る物が揃った（ここから入口が SIGTERM / SIGINT / SIGHUP・例外・exit を受ける）。 */
  ready(controls: DaemonControls): void;
  /** daemon の側で終了の理由が起きた（stdio の切断・stdin の EOF・親の死亡）。 */
  requestShutdown(reason: string): void;
}

/** Nitro（plugin）が入口へ渡す物。 */
export interface NitroSide {
  /** daemon を組み立てて起こす（前の runDaemon）。待受・控えの復元を始めたら resolve。 */
  start(entry: EntrySide): Promise<void>;
  /** Nitro の close の hook を呼ぶ。 */
  close(): Promise<void>;
}

const g = globalThis as unknown as Record<symbol, NitroSide | undefined>;

export const publishNitroSide = (side: NitroSide): void => {
  g[NITRO_BRIDGE_KEY] = side;
};

export const nitroSide = (): NitroSide | undefined => g[NITRO_BRIDGE_KEY];
