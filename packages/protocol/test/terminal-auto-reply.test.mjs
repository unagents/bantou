import { test } from "node:test";
import assert from "node:assert/strict";
import { isTerminalAutoReplyOnly, terminalAutoRepliesOf } from "../dist/index.js";

const b = (s) => new Uint8Array(Buffer.from(s, "latin1"));
const only = (s) => isTerminalAutoReplyOnly(b(s));
const pick = (s) => Buffer.from(terminalAutoRepliesOf(b(s))).toString("latin1");

test("端末の自動応答の列は通す", () => {
  for (const s of [
    "\x1b[?62;22c", "\x1b[>0;276;0c", "\x1b[0n", "\x1b[12;40R", "\x1b[?12;40R", "\x1b[?2004;2$y", "\x1b[4;1$y",
    "\x1b[?0u", "\x1b[?31u", "\x1b[I", "\x1b[O", "\x1bP>|xterm.js(5.0)\x1b\\",
    "\x1b]11;rgb:1e1e/1e1e/1e1e\x07", "\x1b]10;rgb:ffff/ffff/ffff\x1b\\", "\x1b[?62;22c\x1b[12;40R\x1b[I",
  ]) assert.equal(only(s), true, JSON.stringify(s));
});

test("文字・Enter・Esc 単独・矢印・貼り付け・mouse・空は通さない", () => {
  for (const s of ["a", "hello", "\r", "\n", "\x1b", "\x1b[A", "\x1bOA", "\x1b[200~\x1b[I\x1b[201~", "\x1b[200~text\x1b[201~", "\x1b[<0;10;5M", "\x1b[M !!", ""]) {
    assert.equal(only(s), false, JSON.stringify(s));
  }
  assert.equal(pick("\x1b[200~\x1b[I\x1b[201~"), "");
  assert.equal(pick("\x1b[200~\x1b[I"), "");
});

test("混ざった入力は自動応答の部分だけを返す", () => {
  assert.equal(pick("ab\x1b[?62;22cc\r\x1b[12;40R"), "\x1b[?62;22c\x1b[12;40R");
  assert.equal(pick("\x1b[200~x\x1b[201~\x1b[I"), "\x1b[I");
  assert.equal(only("a\x1b[I"), false);
  assert.equal(pick("\x1b\x1b[I"), "\x1b[I");
});
