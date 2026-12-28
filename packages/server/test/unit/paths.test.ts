import { test } from "node:test";
import assert from "node:assert/strict";
import { KEEP_ENTRIES, capDir, capStateFile, jsonlDir, jsonlFile, runLogDir, workerDir } from "../../server/utils/paths";
import { isValidCapName } from "../../shared/utils/validators";

test("paths: cap の path は <workspace>/<cap の名前>/、worker の dir はその下の <worker の id>/", () => {
  assert.equal(capDir("/ws", "cap-1"), "/ws/cap-1");
  assert.equal(workerDir("/ws", "cap-1", "w_1"), "/ws/cap-1/w_1");
  assert.equal(runLogDir("/ws/cap-1/w_1"), "/ws/cap-1/w_1/logs");
});

test("paths: state.json は cap の path に 1 つ、jsonl は cap の jsonl/ に worker の id を名前に入れて置く", () => {
  assert.equal(capStateFile("/ws/cap-1"), "/ws/cap-1/state.json");
  assert.equal(jsonlDir("/ws/cap-1"), "/ws/cap-1/jsonl");
  assert.equal(jsonlFile("/ws/cap-1", "w-0123456789"), "/ws/cap-1/jsonl/w-0123456789.jsonl");
  assert.throws(() => jsonlFile("/ws/cap-1", "../x"), /worker_id が不正/);
});

test("paths: bash の rm が守るのは worktree の root の .git だけ（logs・state.json は worker の dir に無い）", () => {
  assert.deepEqual([...KEEP_ENTRIES], [".git"]);
});

for (const id of ["../x", "a b", "", "a/b", "..", "."]) {
  test(`paths: 不正な worker の id ${JSON.stringify(id)} は拒否`, () => {
    assert.throws(() => workerDir("/ws", "cap-1", id), /worker_id が不正/);
  });
}

for (const name of ["../x", "a b", "", "a/b", "..", ".", "cap.1", "~cap", "cap\0", "/abs", "キャップ"]) {
  test(`paths: 英数字・_・- 以外を含む cap の名前 ${JSON.stringify(name)} は拒否`, () => {
    assert.equal(isValidCapName(name), false);
    assert.throws(() => capDir("/ws", name), /cap の名前が不正/);
    assert.throws(() => workerDir("/ws", name, "w-1"), /cap の名前が不正/);
  });
}

test("paths: 英数字・_・- だけの cap の名前は通す", () => {
  for (const name of ["cap", "CAP_1", "master-cap", "a", "0", "-x_"]) assert.equal(isValidCapName(name), true, name);
  assert.equal(isValidCapName(undefined), false);
  assert.equal(isValidCapName(1), false);
});
