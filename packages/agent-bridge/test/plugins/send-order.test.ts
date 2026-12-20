/**
 * 発言と操作の順（src/plugins/shared/send-order.ts）。自分の側の仕事は待ち、相手の返事は待たない。
 * 時間では待たず、test が開ける口（deferred）で、どこまで進むかを決める。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSendOrder } from "../../src/plugins/shared/send-order.ts";

const deferred = <T = void>() => { let go!: (v: T) => void; const p = new Promise<T>((r) => { go = r; }); return { p, go }; };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

describe("発言と操作の順", () => {
  it("操作は、先に頼まれた発言の自分の側の仕事（添付の読み）を待ち、後に頼まれた発言は操作の後に渡る", async () => {
    const o = createSendOrder();
    const wrote: string[] = [];
    const read = deferred();
    const a = o.send(async () => { await read.p; wrote.push("a"); });
    const stop = o.op(async () => { wrote.push("interrupt"); });
    const b = o.send(async () => { wrote.push("b"); });
    await settle();
    assert.deepEqual(wrote, []);
    read.go();
    await Promise.all([a, stop, b]);
    assert.deepEqual(wrote, ["a", "interrupt", "b"]);
    assert.equal(o.sending, false);
  });

  it("相手の返事を待つ発言は待たない。その後ろに並んだ発言も待たない。発言どうしの順は守る", async () => {
    const o = createSendOrder();
    const wrote: string[] = [];
    const answer = deferred();
    const a = o.send(async () => { await o.peer(answer.p); wrote.push("a"); });
    const b = o.send(async () => { wrote.push("b"); });
    await o.op(async () => { wrote.push("interrupt"); });
    assert.deepEqual(wrote, ["interrupt"]);
    assert.equal(o.sending, true);
    answer.go();
    await Promise.all([a, b]);
    assert.deepEqual(wrote, ["interrupt", "a", "b"]);
  });

  it("添付を読んでから相手を待つ発言: 読む間は待ち、相手を待ち始めた所で操作が進む", async () => {
    const o = createSendOrder();
    const wrote: string[] = [];
    const read = deferred(), answer = deferred();
    void o.send(async () => { await read.p; wrote.push("read"); await o.peer(answer.p); wrote.push("a"); });
    const stop = o.op(async () => { wrote.push("interrupt"); });
    await settle();
    assert.deepEqual(wrote, []);
    read.go();
    await stop;
    assert.deepEqual(wrote, ["read", "interrupt"]);
    answer.go();
  });

  it("操作の答えが来なくても、次の発言・操作は進む。失敗した発言・操作は、後ろを止めない", async () => {
    const o = createSendOrder();
    const wrote: string[] = [];
    const never = new Promise<void>(() => undefined);
    void o.op(() => { wrote.push("op1"); return never; });
    await assert.rejects(() => o.send(async () => { wrote.push("bad"); throw new Error("x"); }));
    await assert.rejects(() => o.op(async () => { wrote.push("op2"); throw new Error("y"); }));
    await o.send(async () => { wrote.push("a"); });
    assert.deepEqual(wrote, ["op1", "bad", "op2", "a"]);
  });

  it("相手の口が開く前に頼んだ操作は、開いてから、頼んだ順に渡る", async () => {
    const o = createSendOrder();
    const wrote: string[] = [];
    const open = deferred();
    const all = [o.op(async () => { wrote.push("model1"); }, { open: open.p }), o.send(async () => { wrote.push("a"); }), o.op(async () => { wrote.push("model2"); }, { open: open.p })];
    await settle();
    assert.deepEqual(wrote, []);
    open.go();
    await Promise.all(all);
    assert.deepEqual(wrote, ["model1", "a", "model2"]);
  });

  it("中断（hurry）: 相手を待つ発言を進められる時は、進めて全部渡してから渡す。進められない時は待たない", async () => {
    for (const can of [true, false]) {
      const o = createSendOrder();
      const wrote: string[] = [];
      const answer = deferred();
      const sends = [o.send(async () => { await o.peer(answer.p); wrote.push("a"); }), o.send(async () => { wrote.push("b"); })];
      const stop = o.op(async () => { wrote.push("interrupt"); }, { hurry: () => { if (can) answer.go(); return can; } });
      await settle();
      assert.deepEqual(wrote, can ? ["a", "b", "interrupt"] : ["interrupt"]);
      answer.go();
      await Promise.all([...sends, stop]);
    }
  });

  it("相手を待つ間だけ印を知らせる。quiet の待ちは知らせない", async () => {
    const marks: unknown[] = [];
    const o = createSendOrder((w) => marks.push(w));
    await o.send(async () => { await o.peer(Promise.resolve(), true); });
    assert.equal(marks.length, 0);
    const answer = deferred();
    const sent = o.send(async () => { await o.peer(answer.p); marks.push(marks.length === 2); });
    await settle();
    assert.deepEqual(marks, [true]);
    answer.go();
    await sent;
    assert.deepEqual(marks, [true, false, true], "書く前に、待ち終えた印が出ている");
  });
});
