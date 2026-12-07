/** app 再起動後の状況確認（docs/design/app-restart-check.md）。起動の指示（引数）として渡す形。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRestartChecker, RESTART_CHECK_TEXT } from "../src/restart-check.js";

function setup(opts: { resessionPending?: boolean; suffix?: { text: string; sent: () => void } } = {}) {
  const logs: string[] = [];
  const checker = createRestartChecker({
    resessionPending: () => opts.resessionPending ?? false,
    log: (m) => void logs.push(m),
    ...(opts.suffix ? { suffix: () => opts.suffix } : {}),
  });
  return { checker, logs };
}

test("prepare: 起動の指示は確認の本文そのもの（1 行）。入力の貼り付けは無い", () => {
  const { checker } = setup();
  const run = checker.prepare("s1")!;
  assert.equal(run.prompt, RESTART_CHECK_TEXT);
  assert.ok(!run.prompt.includes("\n"));
});

test("リセッション待ちの session には付けない（重ねない）。見送りを log に残す", () => {
  const { checker, logs } = setup({ resessionPending: true });
  assert.equal(checker.prepare("s1"), undefined);
  assert.ok(logs.some((l) => l.includes("リセッション待ち")));
});

test("承認の添え書きは同じ指示の後ろに 1 行で足され、released の時だけ sent が呼ばれる（failed・unknown では呼ばない）", async () => {
  for (const [outcome, want] of [["released", 1], ["failed", 0], ["unknown", 0]] as const) {
    let sent = 0;
    const { checker } = setup({ suffix: { text: "知らせ A\n知らせ B", sent: () => void sent++ } });
    const run = checker.prepare("s1")!;
    assert.equal(run.prompt, `${RESTART_CHECK_TEXT} 知らせ A 知らせ B`);
    await run.settle(outcome);
    assert.equal(sent, want, outcome);
  }
});

test("1 回だけ: 起動のたびに prepare する（持ち越す印が無い）。届かなくても自分では再送しない", async () => {
  const { checker } = setup();
  const a = checker.prepare("s1")!;
  await a.settle("unknown");
  // 別の起動（自動の再起動など）は prepare を呼ばないので、指示は付かない。呼ばれた時だけ作る
  assert.equal((checker as unknown as Record<string, unknown>).onHook, undefined, "SessionStart を待つ経路は無い");
});
