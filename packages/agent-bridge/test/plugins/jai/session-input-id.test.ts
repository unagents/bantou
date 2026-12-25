/**
 * 再開した会話への発言の id（session.ts。Issue #195）。SDK は、再開した会話に保存済みの id の発言を queueFull で拒む。
 * 発言の連番は session の object ごとに 1 から始まるので、id の頭が同じだと、Center の起こし直しの後の 1 件目が前の 1 件目と重なる。
 * 偽の子（FAKE_INPUT_IDS）で、頭を固定すると落ち、既定（object ごとの語）では通る事を見る。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJaiSession, type JaiInputOutcome } from "../../../src/plugins/jai/session.ts";

const fixture = fileURLToPath(new URL("./fixtures/fake-jai-session.mjs", import.meta.url));
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 会話を 1 つ開いて発言を 1 件送り、その結末と、失敗の知らせの有無を返す。 */
async function oneInput(dir: string, extra: { resumeSessionId?: string; inputIdPrefix?: string }) {
  let failed = false;
  const s = createJaiSession({
    command: process.execPath, args: [fixture], cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: "normal", FAKE_RECORDS: join(dir, "records"), FAKE_INPUT_IDS: join(dir, "input-ids") },
    plan: () => ({ options: { agent: "test-agent", builtinTools: true } as never }),
    emit: () => {},
    decide: async () => ({ decision: "deny", reason: "test" }),
    onFail: () => { failed = true; },
    maxRestarts: 0,
    ...extra,
  });
  try {
    assert.equal((await s.start()).ok, true);
    const sessionId = s.sessionId;
    let outcome: JaiInputOutcome | undefined;
    assert.equal(s.send("hello", { text: "hello", from: { kind: "user" } as never }, (o) => { outcome = o; }), true);
    const end = Date.now() + 5000;
    // 通る時は、run が終わって ready に戻るまで待つ（記録と id が保存される）。落ちる時は、結末か失敗の知らせが来る
    while (!failed && !(outcome?.ok === false) && !(outcome?.ok === true && s.state === "ready")) {
      assert.ok(Date.now() < end, "発言の結末が来ない");
      await delay(10);
    }
    return { sessionId, ok: outcome?.ok === true && !failed };
  } finally {
    await s.stop();
  }
}

test("再開した会話の 1 件目の発言の id が、保存済みの id と重ならない（#195）", async (t) => {
  const fixed = mkdtempSync(join(tmpdir(), "jai-input-id-"));
  const unique = mkdtempSync(join(tmpdir(), "jai-input-id-"));
  t.after(() => { rmSync(fixed, { recursive: true, force: true }); rmSync(unique, { recursive: true, force: true }); });

  // 再現: 頭が同じ（直す前の u-1）だと、別の object で再開した 1 件目が拒まれる
  const a1 = await oneInput(fixed, { inputIdPrefix: "u-" });
  assert.equal(a1.ok, true);
  assert.ok(a1.sessionId);
  const a2 = await oneInput(fixed, { inputIdPrefix: "u-", resumeSessionId: a1.sessionId! });
  assert.equal(a2.ok, false, "偽の子が、保存済みの id を拒む事（再現の前提）");

  // 既定: object ごとの語が入るので、同じ会話を再開した 1 件目も通る
  const b1 = await oneInput(unique, {});
  assert.equal(b1.ok, true);
  assert.ok(b1.sessionId);
  const b2 = await oneInput(unique, { resumeSessionId: b1.sessionId! });
  assert.equal(b2.sessionId, b1.sessionId);
  assert.equal(b2.ok, true);
});
