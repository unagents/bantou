// 本物の I/O（file・子 process・socket）を待つ test の共通の待ち。回数でなく実時間で数える（遅い disk・重い host で足りなくなる）。
// 条件が満ちるまで、実時間で 10 秒まで待つ。過ぎたら、何を待ったか・かかった実時間・今の状態を文に出して落とす。
// 「起きない事」を確かめる短い待ち・偽の時計の待ちには使わない（そちらは待つ事自体が確かめ）。
export const WAIT_UNTIL_MS = 10_000;

export async function waitUntil<T>(
  what: string,
  cond: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  opts: { ms?: number; state?: () => unknown; stepMs?: number } = {},
): Promise<T> {
  const ms = opts.ms ?? WAIT_UNTIL_MS;
  const t0 = Date.now();
  for (;;) {
    const v = await cond();
    if (v) return v;
    const took = Date.now() - t0;
    if (took > ms) {
      let state = "";
      if (opts.state) {
        try { state = `。今の状態: ${JSON.stringify(opts.state())}`; } catch (e) { state = `。今の状態を読めない: ${(e as Error).message}`; }
      }
      throw new Error(`待ちが実時間 ${took}ms（上限 ${ms}ms）で満ちない: ${what}${state}`);
    }
    await new Promise((r) => setTimeout(r, opts.stepMs ?? 10));
  }
}
