import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore, createSubmitTracker, type SubmitTracker } from "../src/core.js";
import { codexSendText } from "../src/agents/codex/notice.js";
import { FakeCodexInput } from "./fake-codex-input.js";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RUNS = Number(process.env.DRAFT_RANDOM_RUNS ?? 5000);
const KEYS = ["a", "b", "あい", " ", "foo bar", "x-y", "\x7f", "\x08", "\x15", "\x17", "\x03", "\x0b", "\r", "\t", "\n", "\x1b[A", "\x1b[B", "\x1b[D", "\x10", "\x0e", "\x12", "\x19", "\x1b[18~", "\x1bz", "\x1b", "\x1b\x1b", "\x1b[200~p1\np2\x1b[201~", `\x1b[200~${"L".repeat(1200)}\x1b[201~`, "\x1b\x7f", "\x1b[<0;3;4M", "\x1b[I", "[messenger message from a] hi", "[再送] x", "NOTICE-like"];

/** 直す前の振る舞い（turn の始まりで戻す・本文で区別しない）。DRAFT_LEGACY=1 で、直す前に落ちる事を確かめる。 */
function legacyTracker(core: ReturnType<typeof createCore>): SubmitTracker {
  return { centerWrote: () => {}, turnStarted: () => core.consumeUserSubmit("s", true), userMessage: () => core.consumeUserSubmit("s"), turnEnded: () => {} };
}

type Ev = { t: "ts" } | { t: "um"; text: string } | { t: "te" };

/** 1 本の試行。違反の理由を返す（無ければ null）。 */
export function runDraftTrial(seed: number, trace: string[] = []): string | null {
  const rnd = rng(seed);
  const pick = (n: number) => Math.floor(rnd() * n);
  const fake = new FakeCodexInput();
  const core = createCore({ activityOf: () => fake.activity });
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  const tr = process.env.DRAFT_LEGACY ? legacyTracker(core) : createSubmitTracker(core, "s", true);
  // 記録に出る event（turn-started と、遅れて来る user-message）。順番は保つが、いつ届くかは分からない
  const pend: Ev[] = [];
  let noticeNo = 0;
  const deliver = (): void => {
    const ev = pend.shift();
    if (!ev) return;
    trace.push(`record ${ev.t}${ev.t === "um" ? " " + JSON.stringify(ev.text.slice(0, 20)) : ""}`);
    if (ev.t === "ts") tr.turnStarted();
    else if (ev.t === "um") tr.userMessage(ev.text);
    else tr.turnEnded();
  };
  const recordUser = (texts: string[], startsTurn: boolean): void => {
    for (const t of texts) {
      if (startsTurn) pend.push({ t: "ts" });
      pend.push({ t: "um", text: t });
    }
  };
  const n = 5 + pick(40);
  for (let i = 0; i < n; i++) {
    const ev = pick(10);
    if (ev <= 4) {
      // 利用者が打つ（入力欄と見積りの両方へ）
      const k = KEYS[pick(KEYS.length)];
      trace.push(`key ${JSON.stringify(k)} @${fake.activity}`);
      const before = fake.submitted.length;
      const queuedBefore = fake.queued.length;
      core.userInput("s", Buffer.from(k));
      fake.write(k);
      if (fake.exited) {
        // 利用者の Ctrl-C での終了は center の責任ではない。試行を終える
        return null;
      }
      void queuedBefore;
      if (fake.submitted.length > before) recordUser(fake.submitted.slice(before), fake.activity !== "working");
    } else if (ev === 5) {
      const next = (["idle", "working", "needs-input"] as const)[pick(3)];
      trace.push(`activity ${next}`);
      if (fake.activity === "working" && next !== "working" && fake.queued.length > 0 && !fake.aborted) {
        // 順番待ちの文が処理される（利用者の発言として記録に出る）
        recordUser(fake.queued, true);
        fake.submitted.push(...fake.queued);
        fake.queued = [];
      }
      fake.activity = next;
    } else if (ev === 6) {
      // 中断（実行中に Esc・空の Ctrl-C）。順番待ちの文が入力欄に戻る
      if (fake.activity === "working" || fake.aborted) {
        trace.push("abort");
        fake.aborted = false;
        fake.activity = "idle";
        fake.abort();
        core.noteTurnAborted("s");
      }
    } else if (ev === 7) {
      // center の知らせの turn（queue から始まる）。本文は遅れて来る。本文が来ないまま終わる事もある
      const text = `NOTICE-Q${noticeNo++}`;
      tr.centerWrote(text);
      trace.push("center-queue-turn");
      pend.push({ t: "ts" });
      if (pick(4) > 0) pend.push({ t: "um", text });
      pend.push({ t: "te" });
    } else {
      // center が知らせを書く（本物の送り方: 待機中で書きかけ無しの時だけ。paste + Enter）
      const state = fake.activity === "idle" ? "idle" : fake.activity === "working" ? "working" : "needs-input";
      const d = codexSendText("NOTICE", state);
      if (!d.send) continue;
      if (core.userDraft("s")) continue;
      trace.push("center-write");
      const had = fake.text();
      for (const st of d.plan.steps) {
        const b = st.bytes.toString();
        fake.write(b);
        if (fake.exited) return "center の書き込みで codex が終了した";
      }
      if (had !== "") return `center が書いた文が、利用者の書きかけとつながった: ${JSON.stringify(had)}`;
      fake.submitted.pop();
      tr.centerWrote("NOTICE");
      pend.push({ t: "ts" }, { t: "um", text: "NOTICE" }, { t: "te" });
    }
    // 記録は遅れて届く（0〜2 件ずつ）。順番は変わらないが、利用者の打鍵とは前後する
    for (let k = pick(3); k > 0; k--) deliver();
    // 性質: 入力欄に文が在るのに、見積りが「書きかけ無し」になってはいけない
    if (!fake.empty && !core.userDraft("s")) return `見積りが書きかけ無しに倒れた: 入力欄=${JSON.stringify(fake.text().slice(0, 30))}`;
  }
  return null;
}

test(`乱数 ${RUNS} 本: center が書いた文が利用者の書きかけとつながらない・center の書き込みで codex が終了しない`, () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const trace: string[] = [];
    const bad = runDraftTrial(seed, trace);
    assert.equal(bad, null, `seed=${seed} ${bad}\n${trace.join("\n")}`);
  }
});

// 乱数で見つけた間違いは、小さい列にして、ここに名前を付けて残す

test("回帰（乱数 seed=460）: 1000 字を超える貼り付け（札）の後ろの Ctrl-W で、札の分まで消えた事にしない", () => {
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.userInput("s", Buffer.from(`\x1b[200~${"L".repeat(1200)}\x1b[201~`));
  core.userInput("s", Buffer.from("a"));
  core.userInput("s", Buffer.from("\x17"));
  assert.equal(core.userDraft("s"), true);
  core.userInput("s", Buffer.from("\x7f"));
  assert.equal(core.userDraft("s"), false, "札は Backspace 1 回で全部消える");
});

test("回帰: 中断の後に center の paste を書いても、利用者が実行中に Tab で入れた順番待ちの文が戻った入力欄に混ざらない", () => {
  const core = createCore({ activityOf: () => "working" });
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  core.userInput("s", Buffer.from("queued\t"));
  core.noteTurnAborted("s");
  assert.equal(core.userDraft("s"), true);
});

// 乱数 seed=2662（直す前に落ちた列）を小さくした物: 実行中に Tab で順番待ちにした文は、center の知らせの turn では処理されない

function mk(activity: "idle" | "working") {
  const core = createCore({ activityOf: () => activity });
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  return { core, tr: createSubmitTracker(core, "s", true) };
}

test("回帰（乱数 seed=2662）: 順番待ちの文が在る間に center の知らせの turn が始まっても、中断で戻った文を「書きかけ無し」にしない", () => {
  const { core, tr } = mk("working");
  core.userInput("s", Buffer.from("[再送] x\t"));
  tr.centerWrote("NOTICE");
  tr.turnStarted();
  tr.userMessage("NOTICE");
  tr.turnEnded();
  core.noteTurnAborted("s");
  assert.equal(core.userDraft("s"), true);
});

test("回帰: 待機中の Tab（送信か無変化か不明）の後に center の知らせの turn が始まっても、書きかけを消さない。利用者の発言の本文が来て初めて戻す", () => {
  const { core, tr } = mk("idle");
  core.userInput("s", Buffer.from("abc\t"));
  tr.centerWrote("NOTICE");
  tr.turnStarted();
  assert.equal(core.userDraft("s"), true, "turn-started では戻さない");
  tr.userMessage("NOTICE");
  assert.equal(core.userDraft("s"), true, "center の本文では戻さない");
  tr.turnEnded();
  tr.turnStarted();
  tr.userMessage("abc");
  assert.equal(core.userDraft("s"), false, "利用者の本文で戻す");
});

test("回帰: 本文が来ないまま turn が終わった時は、戻さない側に倒す", () => {
  const { core, tr } = mk("idle");
  core.userInput("s", Buffer.from("abc\t"));
  tr.turnStarted();
  tr.turnEnded();
  assert.equal(core.userDraft("s"), true);
});

test("回帰: 利用者が知らせと同じ形の文を書いても、控えと一致しなければ利用者の発言として戻す。「残った文 + 利用者の文」も利用者の発言", () => {
  const a = mk("idle");
  a.core.userInput("s", Buffer.from("[messenger message from a] hi\t"));
  a.tr.turnStarted();
  a.tr.userMessage("[messenger message from a] hi");
  assert.equal(a.core.userDraft("s"), false);
  const b = mk("idle");
  b.tr.centerWrote("LEFT");
  b.core.userInput("s", Buffer.from("LEFTmore\t"));
  b.tr.turnStarted();
  b.tr.userMessage("LEFTmore");
  assert.equal(b.core.userDraft("s"), false);
});
