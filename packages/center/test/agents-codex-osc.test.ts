import assert from "node:assert/strict";
import { test } from "node:test";
import { createOscScanner, MAX_OSC_BYTES, parseCodexOsc, type CodexScreenSignal } from "../src/agents/codex/osc.js";
import { loadScene, sceneNames } from "./helpers/codex-replay.js";

const ESC = "\x1b";
const scan = (...chunks: (string | Buffer)[]): string[] => {
  const s = createOscScanner();
  return chunks.flatMap((c) => s.feed(typeof c === "string" ? Buffer.from(c, "utf8") : c));
};
const status = (state: string, rest: Partial<Extract<CodexScreenSignal, { type: "status" }>> = {}) => ({ type: "status", id: null, state, kind: null, ...rest });

test("OSC: 終わりの形は BEL と ESC \\ の両方。間の文字や他の escape の列は出さない", () => {
  assert.deepEqual(scan(`a${ESC}[31mb${ESC}]0;Ready\x07c${ESC}]7501;state=idle${ESC}\\d${ESC}(B`), ["0;Ready", "7501;state=idle"]);
});

test("OSC: 実物の端末の出力を、1 byte ずつ・どこで切っても、まとめて渡した時と同じ結果になる", () => {
  let found = 0;
  for (const name of sceneNames()) {
    const data = Buffer.from(loadScene(name).tty.map(([, s]) => s).join(""), "latin1");
    const whole = scan(data);
    found += whole.length;
    assert.deepEqual(scan(...Array.from(data, (b) => Buffer.from([b]))), whole, name);
    assert.deepEqual(scan(...Array.from({ length: Math.ceil(data.length / 7) }, (_, i) => data.subarray(i * 7, i * 7 + 7))), whole, name);
  }
  assert.ok(found > 100);
  const short = Buffer.from(`x${ESC}]7501;state=blocked:kind=question${ESC}\\${ESC}]2;題名 ✳\x07y`, "utf8");
  for (let i = 0; i <= short.length; i++) assert.deepEqual(scan(short.subarray(0, i), short.subarray(i)), ["7501;state=blocked:kind=question", "2;題名 ✳"], `${i}`);
});

test("OSC: 途中で打ち切られた列は捨て、次の列から読む", () => {
  assert.deepEqual(scan(`${ESC}]7501;state=wor${ESC}[2J${ESC}]7501;state=idle\x07`), ["7501;state=idle"]);
  assert.deepEqual(scan(`${ESC}]7501;state=wor${ESC}]7501;state=done\x07`), ["7501;state=done"]);
  assert.deepEqual(scan(`${ESC}]7501;state=wor\x18king\x07${ESC}]0;a\x07`), ["0;a"]);
  assert.deepEqual(scan(`${ESC}${ESC}]0;a\x07`), ["0;a"]);
});

test("OSC: UTF-8 の文字の途中の 0x9c を終わりと見ない", () => {
  assert.ok(Buffer.from("✜", "utf8").includes(0x9c));
  assert.deepEqual(scan(`${ESC}]0;a✜b\x07`), ["0;a✜b"]);
});

test("OSC: 長すぎる列は捨てて、次の列から読む。終わらない列で memory が増え続けない", () => {
  assert.deepEqual(scan(`${ESC}]0;${"a".repeat(MAX_OSC_BYTES - 2)}\x07`).map((s) => s.length), [MAX_OSC_BYTES]);
  assert.deepEqual(scan(`${ESC}]0;${"a".repeat(MAX_OSC_BYTES - 1)}\x07${ESC}]0;b\x07`), ["0;b"]);
  const s = createOscScanner();
  const junk = Buffer.alloc(1024 * 1024, "a");
  s.feed(Buffer.from(`${ESC}]52;c;`));
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 48; i++) assert.deepEqual(s.feed(junk), []);
  assert.ok(process.memoryUsage().heapUsed - before < 100 * 1024 * 1024); // 持ち続けると 380MB を超える
  assert.deepEqual(s.feed(Buffer.from(`${ESC}]0;b\x07`)), ["0;b"]);
});

test("OSC: reset すると、書きかけの列を忘れる", () => {
  const s = createOscScanner();
  s.feed(Buffer.from(`${ESC}]0;a`));
  s.reset();
  assert.deepEqual(s.feed(Buffer.from(`b\x07${ESC}]0;c\x07`)), ["0;c"]);
});

test("状態の列: 状態・種類・確認の id を読む", () => {
  assert.deepEqual(parseCodexOsc("7501;state=working:app=codex"), status("working"));
  assert.deepEqual(parseCodexOsc("7501;state=blocked:app=codex:kind=permission"), status("blocked", { kind: "permission" }));
  assert.deepEqual(parseCodexOsc("7501;state=blocked:app=codex:kind=question:id=startup/update"), status("blocked", { kind: "question", id: "startup/update" }));
  assert.deepEqual(parseCodexOsc("7501;state=clear:id=startup/trust"), status("clear", { id: "startup/trust" }));
  assert.deepEqual(parseCodexOsc("7501;new=1:state=idle:x"), status("idle"));
});

test("状態の列: 知らない状態・欠けた項目・別の program の列は読まない", () => {
  for (const s of ["7501;state=paused:app=codex", "7501;app=codex", "7501;", "7501", "", ";", "7501;state=idle:app=other", "9;state=idle", "21337;status=Idle"]) assert.equal(parseCodexOsc(s), null, s);
});

test("題名: 会話の id（先頭 29 文字か全部）を読む。id の無い題名は読まない", () => {
  const id = "01234567-89ab-7cde-8f01-23456789abcd";
  const thread = (idPrefix: string) => ({ type: "thread", idPrefix });
  assert.deepEqual(parseCodexOsc(`0;Ready | ${id.slice(0, 29)}...`), thread(id.slice(0, 29)));
  assert.deepEqual(parseCodexOsc(`2;Working | ${id.slice(0, 31)}…`), thread(id.slice(0, 31)));
  assert.deepEqual(parseCodexOsc(`0;${id}`), thread(id));
  for (const s of ["0;Ready", "0;", `0;Ready | ${id.slice(0, 29)}`, `0;Ready | ${id.slice(0, 20)}...`, `0;x${id}`, `0;${id} | other`, `1;${id}`]) assert.equal(parseCodexOsc(s), null, s);
});
