/**
 * 預かっている知らせ（まだ会話に届いていない message）の置き場。center の再起動で消えないよう、状態 dir に session ごとの file（0600）で残す。
 * 渡せたら消し、session を消したら消す。再起動の後に 1 回だけ読み戻す。
 * （broker の未読に残す案は、身代わりが別 process で message を受け取った時点で broker が既読にするため、center からは遅らせられない。）
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "./log.js";
import type { PendingRecord } from "./notice-delivery.js";

export interface NoticeStore {
  /** records が空なら file を消す。投げない。 */
  save(session: string, records: PendingRecord[]): void;
  /** 残っている物を全部読む（読んだ file は消さない。渡せた時の save で消える）。 */
  loadAll(): { session: string; records: PendingRecord[] }[];
}

export function createNoticeStore(dir: string, log: Logger): NoticeStore {
  const fileOf = (session: string): string => join(dir, `${createHash("sha256").update(session).digest("hex").slice(0, 32)}.json`);
  return {
    save(session, records) {
      try {
        const file = fileOf(session);
        if (records.length === 0) {
          rmSync(file, { force: true });
          return;
        }
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, JSON.stringify({ v: 2, session, records }), { mode: 0o600 });
        chmodSync(tmp, 0o600);
        renameSync(tmp, file);
      } catch (e) {
        log(`預かった知らせを保存できない: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    loadAll() {
      const out: { session: string; records: PendingRecord[] }[] = [];
      try {
        for (const f of readdirSync(dir)) {
          if (!f.endsWith(".json")) continue;
          try {
            const v = JSON.parse(readFileSync(join(dir, f), "utf8")) as { session?: unknown; texts?: unknown; records?: unknown };
            if (typeof v.session !== "string") continue;
            if (Array.isArray(v.records) && v.records.every((r) => r && typeof r === "object" && typeof (r as PendingRecord).text === "string")) out.push({ session: v.session, records: (v.records as PendingRecord[]).map((r) => ({ ...r, status: r.status === "handed" ? "handed" : "held" })) });
            else if (Array.isArray(v.texts) && v.texts.every((t) => typeof t === "string")) out.push({ session: v.session, records: (v.texts as string[]).map((text) => ({ text, status: "held" as const })) }); // 前の形
          } catch {
            log(`預かった知らせの file を読めない: ${f}`);
          }
        }
      } catch {
        // dir が無ければ何も無い
      }
      return out;
    },
  };
}
