import type { DaemonControls } from "./center-bridge.js";

/** 強制終了の猶予に足す余裕（stop は SIGTERM 待ち stopGraceMs の後、SIGKILL 待ちで最大 5 秒）。 */
export const HARD_EXIT_MARGIN_MS = 5_000;

/** daemon の後始末の部品（daemon.ts が持つ物）。 */
export interface DaemonParts {
  remotes: { close(): void };
  coordChild: { stop(): void } | null;
  contextUsage: { stop(): void };
  memoryEvents: { close(): void };
  supervisor: { shutdown(): Promise<void> };
  /** http の口の後始末（MCP session・worker の ws・放置の掃除）。stdio では null。 */
  http: { close(): Promise<void> } | null;
  link: { close(): Promise<void> };
  sleepGate: { close(): Promise<void> };
}

/**
 * daemon の後始末。子の停止を最優先にする（http.close が長引いても子に signal が届くように）:
 * remotes.close → coordChild.stop → contextUsage.stop → memoryEvents.close → [supervisor.shutdown, http.close, link.close, sleepGate.close]。
 * 最初の失敗を投げる（全部を待ってから）。
 */
export async function closeDaemonParts(p: DaemonParts): Promise<void> {
  p.remotes.close();
  p.coordChild?.stop();
  p.contextUsage.stop();
  p.memoryEvents.close();
  const results = await Promise.allSettled([p.supervisor.shutdown(), p.http?.close(), p.link.close(), p.sleepGate.close()]);
  for (const r of results) {
    if (r.status === "rejected") throw r.reason;
  }
}

export interface ShutdownDeps {
  /** 入口の node:http の server を閉じる（closeAllConnections・server.close）。待ち受けていなければ何もしない。 */
  closeServer(): Promise<void>;
  /** Nitro の close の hook。 */
  closeNitro(): Promise<void>;
  exit(code: number): void;
  setTimer?: (fn: () => void, ms: number) => { unref(): unknown };
}

/**
 * 入口の終了（SIGTERM / SIGINT / SIGHUP・例外・stdio の切断・親の死亡）。
 * node:http の server を閉じる事と daemon の後始末（DaemonControls.close）を並べて始め、両方を待ってから Nitro の close の hook を呼ぶ。
 * 間に合わなければ stopGraceMs + HARD_EXIT_MARGIN_MS で子に SIGKILL を送って exit 1。
 */
export function createShutdown(deps: ShutdownDeps): { run(reason: string): Promise<void>; readonly armed: boolean; arm(c: DaemonControls): void } {
  let controls: DaemonControls | null = null;
  let closing = false;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  return {
    get armed() {
      return controls !== null;
    },
    arm(c) {
      controls = c;
    },
    async run(reason) {
      if (closing || !controls) return;
      closing = true;
      const c = controls;
      c.log(`終了開始: ${reason}`);
      const hard = setTimer(() => {
        c.log("終了処理が間に合わず強制終了");
        c.killAllSync("SIGKILL");
        deps.exit(1);
      }, c.stopGraceMs + HARD_EXIT_MARGIN_MS);
      hard.unref();
      // 口（node:http の server）の後始末は daemon の後始末と並べて始める（develop の http.close と同じ。待つ間も既存の接続を閉じ、新しい接続を受けない）
      const serverClosed = deps.closeServer();
      const results = await Promise.allSettled([c.close(), serverClosed]);
      for (const r of results) {
        if (r.status === "rejected") c.log(`終了処理エラー: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
      }
      try {
        await deps.closeNitro();
      } catch (e) {
        c.log(`終了処理エラー: ${e instanceof Error ? e.message : String(e)}`);
      }
      c.log("終了");
      deps.exit(0);
    },
  };
}
