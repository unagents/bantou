/** 開いている購読の中継の数の上限と数え。1 利用者 32 本・全体 256 本。越えたら古い物から閉じる。 */
export const MAX_RELAYS_PER_USER = 32;
export const MAX_RELAYS_TOTAL = 256;
export const RELAY_LOG_EVERY_MS = 10 * 60_000;
export const RELAY_WARN_AT = 200;

interface Entry { user: string; close: () => void }
const open = new Set<Entry>();

export function openRelayCount(): number {
  return open.size;
}

/** 中継を登録する。上限を越える時は、同じ利用者の古い物（全体なら全体で最も古い物）から閉じる。返す関数で外す。 */
export function registerRelay(user: string, close: () => void, log: { warn(m: string): void } = console): () => void {
  const entry: Entry = { user, close };
  const mine = [...open].filter((e) => e.user === user);
  if (mine.length >= MAX_RELAYS_PER_USER) {
    log.warn(`[relay] 1 利用者の購読が上限 ${MAX_RELAYS_PER_USER} 本: 古い物を閉じる`);
    for (const e of mine.slice(0, mine.length - MAX_RELAYS_PER_USER + 1)) drop(e);
  }
  while (open.size >= MAX_RELAYS_TOTAL) {
    log.warn(`[relay] 全体の購読が上限 ${MAX_RELAYS_TOTAL} 本: 古い物を閉じる`);
    drop(open.values().next().value as Entry);
  }
  open.add(entry);
  return () => void open.delete(entry);
}

function drop(e: Entry): void {
  open.delete(e);
  try { e.close(); } catch { /* 既に閉じている */ }
}

let timer: ReturnType<typeof setInterval> | undefined;
/** 10 分ごとに開いている中継の数を 1 行だけ出す（数だけ）。200 本以上は warn。 */
export function startRelayReport(log: { info(m: string): void; warn(m: string): void } = console): void {
  if (timer) return;
  timer = setInterval(() => {
    const n = open.size;
    (n >= RELAY_WARN_AT ? log.warn : log.info)(`[relay] 開いている中継: ${n}`);
  }, RELAY_LOG_EVERY_MS);
  timer.unref?.();
}
