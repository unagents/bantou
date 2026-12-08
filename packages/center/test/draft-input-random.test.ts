import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore } from "../src/core.js";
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
const KEYS = ["a", "b", "あい", " ", "foo bar", "x-y", "\x7f", "\x08", "\x15", "\x17", "\x03", "\x0b", "\r", "\t", "\n", "\x1b[A", "\x1b[B", "\x1b[D", "\x10", "\x0e", "\x12", "\x19", "\x1b[18~", "\x1bz", "\x1b", "\x1b\x1b", "\x1b[200~p1\np2\x1b[201~", `\x1b[200~${"L".repeat(1200)}\x1b[201~`, "\x1b\x7f", "\x1b[<0;3;4M", "\x1b[I"];

/** 1 本の試行。違反の理由を返す（無ければ null）。 */
export function runDraftTrial(seed: number, trace: string[] = []): string | null {
  const rnd = rng(seed);
  const pick = (n: number) => Math.floor(rnd() * n);
  const fake = new FakeCodexInput();
  const core = createCore({ activityOf: () => fake.activity });
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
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
      if (fake.submitted.length > before) core.consumeUserSubmit("s");
      void queuedBefore;
    } else if (ev === 5) {
      const next = (["idle", "working", "needs-input"] as const)[pick(3)];
      trace.push(`activity ${next}`);
      if (fake.activity === "working" && next !== "working" && fake.queued.length > 0 && !fake.aborted) {
        // 順番待ちの文が処理される（利用者の発言として記録に出る）
        fake.submitted.push(...fake.queued);
        fake.queued = [];
        core.consumeUserSubmit("s", true);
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
    }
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
