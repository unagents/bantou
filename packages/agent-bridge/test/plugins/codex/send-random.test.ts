/**
 * 乱数の列で、Codex の発言の約束を確かめる（偽の app-server・偽の時計。process は起こさない）。
 * 発言 5 個に、返事の遅れ・断り・答えの無い相手・turn の終わり・中断・落ち・子の thread の turn を混ぜる。どの列でも:
 *   - 相手が受ける（受けたと見る）のは 1 つの発言につき 1 回まで。断りと返した発言・中断より前に頼まれて出していなかった発言は、後から届かない
 *   - 届かなかった発言には、必ず理由がある（断りの返事か、知らせ）
 *   - 相手の順（受けられた最後の出し方の順）は、待つ上限を過ぎていなければ、頼んだ順
 *   - 子の turn の知らせで、親の状態・中断の向き先が変わらない。最後に親の turn が終われば待機に戻る
 * 列の数は CODEX_RANDOM_RUNS で増やせる（既定 120）。落ちた列は seed で再現する。
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { CHILD, closeWith, openRun, settle, type Call, type Proc } from "./helpers/manual-app-server.ts";

const RUNS = Number(process.env.CODEX_RANDOM_RUNS ?? 40);
const FIRST = Number(process.env.CODEX_RANDOM_SEED ?? 1);
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type Wire = { text: string; proc: number; how: "start" | "steer"; result: "受けた" | "断った" | "答えない"; /** 断りの返事が、落ちる前に届いた（plugin が断りと知った） */ told?: true };
export type Outcome = { trace: string[]; delivered: number; refused: number; crashes: number };

async function sequence(seed: number): Promise<Outcome> {
  const random = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
  const trace: string[] = [];
  const say = (x: string) => void trace.push(x);
  // 起こし直しの答え: すぐ・待たせる（「起こし直しの答え」の手で返す）・失敗
  const t = await openRun({ prepare: (n) => (n === 1 ? "ok" : pick(["ok", "ok", "hold", "error"] as const)) }, { guard: true });
  const h = t.h;
  // 相手: 動いている turn は 1 つ。turn/start は、動いている turn が在れば置き換える。turn/steer は、今の turn と違えば断る
  const wires: Wire[] = [];
  const running = new Map<Proc, string | null>();
  let turns = 0;
  let children: string[] = [];
  let silentStarts = 0;
  const procNo = (p: Proc) => t.f.procs.indexOf(p) + 1;
  const end = (p: Proc, status: string) => {
    const id = running.get(p);
    if (!id) return;
    running.set(p, null);
    say(`turn ${id} の終わり(${status})`);
    p.completed(id, undefined, status);
  };
  const later = (ms: number, f: () => void) => void setTimeout(f, ms);
  const serve = (p: Proc, c: Call) => {
    const [how, ...rest] = c.name.split(":");
    const text = rest.join(":");
    const ms = pick([0, 0, 0, 100, 700, 1500, 3000]);
    if (how === "interrupt") {
      say(`中断が届く(${text})`);
      assert.ok(text.startsWith("tu-"), `中断が親の turn でない物へ向いた: ${text}`);
      later(0, () => { c.ok(); if (running.get(p) === text) end(p, "interrupted"); });
      return;
    }
    const wire: Wire = { text, proc: procNo(p), how: how as "start" | "steer", result: "受けた" };
    wires.push(wire);
    if (how === "start") {
      if (random() < 0.2 && silentStarts++ < 2) { // 答えも知らせも来ない（30 秒で時間切れ）
        wire.result = "答えない"; say(`start ${text} に答えない`);
        later(30_000, () => c.timeout());
        return;
      }
      const id = `tu-${++turns}`;
      say(`start ${text} → ${id}（答え ${ms}ms）`);
      end(p, "interrupted");
      running.set(p, id);
      later(pick([0, 0, 50]), () => { if (running.get(p) === id) p.started(id); });
      later(ms, () => c.ok({ turn: { id } }));
      return;
    }
    if (c.params.expectedTurnId !== running.get(p) || random() < 0.15) {
      wire.result = "断った"; say(`steer ${text} を断る（${ms}ms）`);
      later(ms, () => { if (!dead.has(p) && !p.stopped) wire.told = true; c.refuse(); });
    } else if (random() < 0.15) {
      wire.result = "答えない"; say(`steer ${text} に答えない`);
      later(30_000, () => c.timeout());
    } else { say(`steer ${text} を受ける（${ms}ms）`); later(ms, () => c.ok()); }
  };
  const served = new Set<Call>();
  const dead = new Set<Proc>();
  /** 届いた物に相手が応じ、落ち着くまで回す */
  const flow = async () => {
    for (let quiet = 0; quiet < 3; ) {
      await settle(4);
      const fresh = t.f.procs.flatMap((p) => p.calls.filter((c) => !served.has(c)).map((c) => [p, c] as const));
      for (const [p, c] of fresh) { served.add(c); serve(p, c); }
      mock.timers.tick(0);
      quiet = fresh.length ? 0 : quiet + 1;
    }
  };
  const pass = async (ms: number, step = 50) => { for (let left = ms; left > 0; left -= step) { mock.timers.tick(step); await flow(); } };

  const names = ["m1", "m2", "m3", "m4", "m5"];
  const sends: { text: string; result: "待ち" | "渡した" | string; wiresAtEnd?: number }[] = [];
  /** 効いた中断: それより前に頼まれた発言の数と、その時までに相手へ出した物の数 */
  const cuts: { upto: number; issued: number }[] = [];
  const issued = () => t.f.procs.flatMap((p) => p.calls);
  let crashes = 0;
  const send = () => {
    const text = names[sends.length];
    if (!text) return;
    const s: (typeof sends)[number] = { text, result: "待ち" };
    sends.push(s); say(`送る ${text}`);
    h.send({ text }).then(
      (r) => { s.result = r.accepted ? "渡した" : r.reason; if (!r.accepted) { s.wiresAtEnd = wires.filter((w) => w.text === text).length; say(`${text} の断り: ${r.reason}`); } },
      (e) => { s.result = e.message; s.wiresAtEnd = wires.filter((w) => w.text === text).length; say(`${text} の断り: ${e.message}`); });
  };
  const steps: [number, () => void | Promise<void>][] = [
    [5, send],
    [3, () => end(t.p, "completed")],
    [2, () => {
      const upto = sends.length;
      const asked = issued().filter((c) => c.name.startsWith("interrupt:")).length;
      say("中断");
      void h.interrupt().then(() => "ok", (e) => e.code as string).then((code) => {
        say(`中断の返り: ${code}`);
        if (code === "turn_starting") return; // 届いていない = 何も取りやめない
        const all = issued();
        const at = all.findIndex((c, i) => c.name.startsWith("interrupt:") && all.slice(0, i).filter((x) => x.name.startsWith("interrupt:")).length >= asked);
        cuts.push({ upto, issued: at >= 0 ? at : all.length });
      });
    }],
    [1, () => { if (crashes < 2 && random() < 0.5) { crashes++; say("落ちる"); running.set(t.p, null); children = []; dead.add(t.p); t.p.crash(); } }],
    [2, () => { const id = `child-${turns}-${children.length}-${trace.length}`; children.push(id); say(`子の turn ${id}`); t.p.started(id, CHILD); }],
    [2, () => { const id = children.shift(); if (id) { say(`子の終わり ${id}`); t.p.completed(id, CHILD, pick(["completed", "failed"])); } }],
    [4, () => pass(pick([50, 100, 500, 2500]))],
    [1, () => { say("起こし直しの答え"); t.f.release(); }],
  ];
  const bag = steps.flatMap(([n, f]) => Array.from({ length: n }, () => f));
  for (let i = 0; i < 24 || sends.length < names.length; i++) {
    await pick(bag)();
    if (random() < 0.6) await flow(); // 4 割は、続けて同じ tick で次の事が起きる
  }
  t.f.release(); await flow();
  await pass(5000, 250); // 遅れた返事・待つ上限を全部出し切る
  for (let i = 0; i < 80 && sends.some((s) => s.result === "待ち"); i++) { t.f.release(); mock.timers.tick(1000); await flow(); }
  // ここまでに断りと返した発言・中断で止めた発言が、後から届かない事まで見る
  await pass(36_000, 500);

  const fail = (what: string) => assert.fail(`seed ${seed}: ${what}\n${trace.join("\n")}\n知らせ: ${t.notices().join(" / ")}`);
  for (const s of sends) {
    const mine = wires.filter((w) => w.text === s.text);
    const got = mine.filter((w) => w.result !== "断った");
    if (s.result === "待ち") fail(`${s.text} の返事が返らない`);
    if (got.length > 1) fail(`${s.text} が 2 重に届いた`);
    if (s.result !== "渡した") {
      if (mine.length) fail(`${s.text} は断りと返したのに届いた`);
      if (!/送りませんでした|run already ended/.test(s.result)) fail(`${s.text} の断りの理由が利用者の文でない: ${s.result}`);
    }
    if (s.result === "渡した" && mine.length === 0) fail(`${s.text} は渡したと返したのに、出していない`);
  }
  // 渡したが、断られたと plugin が知って届かなかった発言の数だけ、理由の知らせが在る（断りの返事の前に落ちた物は、届いたか分からない）
  const lost = sends.filter((s) => s.result === "渡した" && !wires.some((w) => w.text === s.text && w.result !== "断った") && wires.some((w) => w.text === s.text && w.told));
  const told = t.notices().filter((x) => /steer_failed: .*送りませんでした/.test(x)).length;
  if (told !== lost.length) fail(`届かなかった発言 ${lost.map((s) => s.text).join()} に対して、理由の知らせが ${told} 件`);
  if (t.notices().some((x) => /steer_failed|turn_start_failed/.test(x) && /timeout|exited|not_sent/.test(x))) fail("語をそのまま出した知らせ");
  // 中断より前に頼まれた発言を、中断の後に新しい turn で走らせない
  for (const cut of cuts) for (const c of issued().slice(cut.issued)) {
    const no = names.indexOf(c.name.replace(/^start:/, ""));
    if (c.name.startsWith("start:") && no >= 0 && no < cut.upto) fail(`${names[no]} が、中断の後に新しい turn で走った`);
  }
  // 頼んだ順: 同じ process の中で、受けられた物どうしが逆にならない（待つ上限を過ぎた後に断られて送り直した物だけは、後になってよい）
  for (let n = 1; n <= t.f.procs.length; n++) {
    const order = wires.filter((w) => w.proc === n && w.result !== "断った").map((w) => ({ no: names.indexOf(w.text), resent: w.how === "start" && wires.some((x) => x.text === w.text && x.result === "断った") }));
    for (let i = 1; i < order.length; i++) if (order[i]!.no < order[i - 1]!.no && !order[i]!.resent) fail(`順が逆: ${order.map((x) => names[x.no]).join()}`);
  }
  // 親の状態: 動いている turn を終えれば、子の turn が残っていても待機に戻る
  if (!t.seen.some((e) => e.kind === "run_end")) {
    t.f.release(); await flow();
    end(t.p, "completed"); await flow(); await pass(31_000, 1000);
    end(t.p, "completed"); await flow();
    const last = t.states().at(-1);
    if (last !== "idle") fail(`最後の状態が ${last}`);
  }
  await closeWith((ms) => mock.timers.tick(ms), h);
  return { trace, delivered: sends.filter((s) => s.result === "渡した").length - lost.length, refused: sends.length - sends.filter((s) => s.result === "渡した").length + lost.length, crashes };
}

test(`乱数の ${RUNS} 列: 2 重に届かない、理由なく消えない、中断・落ち・子の turn の後も順と状態が正しい`, { timeout: 600_000 }, async (c) => {
  const sum = { delivered: 0, refused: 0, crashes: 0 };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
      const r = await sequence(seed);
      sum.delivered += r.delivered; sum.refused += r.refused; sum.crashes += r.crashes;
    }
  } finally { mock.timers.reset(); }
  c.diagnostic(`列 ${RUNS}・届いた ${sum.delivered}・理由つきで届かない ${sum.refused}・落ち ${sum.crashes}`);
  assert.ok(sum.delivered > RUNS && sum.refused > 0 && (RUNS < 50 || sum.crashes > 0), "どの場面も混ざっている");
});
