// カタログの同期の確かめのきっかけ（external-plugin-catalog §4）。
// 「Desktop の更新の後の再接続」と「Center の更新の後の起動」で内部の event（catalogSyncCheck）を出す。
// 受け手（Server への通知の送り出し）は #84 が足す。今は log と test で確かめる。Desktop は Center へ知らせるだけで、Server には書かない。
import { existsSync, readFileSync } from "node:fs";
import { atomicWriteSync } from "./atomic-file.js";

export type CatalogSyncReason = "desktop-updated" | "center-updated";

export interface CatalogSyncCheck {
  event: "catalogSyncCheck";
  reason: CatalogSyncReason;
  /** 今の版（desktop-updated: Desktop の app の版。center-updated: Center の app の版）。 */
  appVersion: string;
  /** 前に記録した版（分からない時は無い）。 */
  previousVersion?: string;
}

export interface CatalogSyncTrigger {
  emit(ev: Omit<CatalogSyncCheck, "event">): void;
  /** 受け手の登録。戻り値は解除。 */
  subscribe(listener: (ev: CatalogSyncCheck) => void): () => void;
}

export function createCatalogSyncTrigger(log: (msg: string) => void = () => {}): CatalogSyncTrigger {
  const listeners = new Set<(ev: CatalogSyncCheck) => void>();
  return {
    emit(ev) {
      const full: CatalogSyncCheck = { event: "catalogSyncCheck", ...ev };
      log(`catalogSyncCheck: reason=${full.reason} appVersion=${full.appVersion}${full.previousVersion ? ` previous=${full.previousVersion}` : ""}`);
      for (const l of [...listeners]) {
        try { l(full); } catch (e) { log(`catalogSyncCheck の受け手が失敗: ${e instanceof Error ? e.message : String(e)}`); }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

function readRecorded(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const v = (JSON.parse(readFileSync(file, "utf8")) as { appVersion?: unknown }).appVersion;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 起動の時に 1 回: 前に記録した Center の版と今の版が違えば「Center の更新」として event を出す。今の版は常に記録する。
 * 今の版が分からない（開発の起動）時は何もしない。記録が無い（初回の起動）時は出さない（更新ではない）。
 */
export function checkCenterUpdated(opts: { file: string; current: string | undefined; trigger: CatalogSyncTrigger; log?: (msg: string) => void }): boolean {
  if (!opts.current) return false;
  const previous = readRecorded(opts.file);
  if (previous === opts.current) return false;
  try {
    atomicWriteSync(opts.file, JSON.stringify({ appVersion: opts.current }) + "\n");
  } catch (e) {
    opts.log?.(`center の版の記録に失敗: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (previous === undefined) return false;
  opts.trigger.emit({ reason: "center-updated", appVersion: opts.current, previousVersion: previous });
  return true;
}
