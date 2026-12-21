import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { GraphqlError } from "../api/graphql-client";
import { M_STOP_SESSION } from "../api/graphql-docs";
import { STOP_NEEDS_UPDATE, stopSessionWith } from "../api/stop-session";
import { clickStop, createStopMarks, STOP_CONFIRM_MESSAGE, STOP_ICON, stopButtonState, wakeButtonShown } from "../composables/stopButton";

const row = (o: Record<string, unknown> = {}) => ({ name: "pm1", sleeping: false, state: "connected" as const, ...o });

describe("止める釦", () => {
  test("動いている session では押せる。眠り・停止済み・つながらない時は押せない", () => {
    assert.equal(stopButtonState(row()).disabled, false);
    assert.equal(stopButtonState(row({ sleeping: true })).disabled, true);
    assert.equal(stopButtonState(row({ state: "stopped" })).disabled, true);
    assert.equal(stopButtonState(row({ unreachable: true })).disabled, true);
  });
  test("押すとまず確かめを出し、承諾で stop が呼ばれる", () => {
    const stopped: string[] = [];
    let msg = "";
    let go: (() => void) | undefined;
    clickStop(row(), (n) => void stopped.push(n), (_n, m, p) => ((msg = m), (go = p)));
    assert.equal(msg, STOP_CONFIRM_MESSAGE);
    assert.match(msg, /引継ぎを作らずに process を止める。作業中ならその作業は止まる。起こすと前の会話の続きで起きる/);
    assert.deepEqual(stopped, []);
    go!();
    assert.deepEqual(stopped, ["pm1"]);
  });
  test("止められない行では確かめも出さない", () => {
    let asked = false;
    clickStop(row({ state: "stopped" }), () => {}, () => (asked = true));
    assert.equal(asked, false);
  });
  test("起こす釦は止まっている（眠っていない）session だけに出る", () => {
    assert.equal(wakeButtonShown(row({ state: "stopped" })), true);
    assert.equal(wakeButtonShown(row()), false);
    assert.equal(wakeButtonShown(row({ state: "stopped", sleeping: true })), false);
  });
});

describe("stopSession API", () => {
  test("stopSession の mutation を name つきで送る", async () => {
    let got: unknown[] = [];
    await stopSessionWith(async (d, v) => void (got = [d, v]), "pm1");
    assert.deepEqual(got, [M_STOP_SESSION, { name: "pm1" }]);
    assert.match(M_STOP_SESSION, /stopSession\(name: \$name\)/);
  });
  test("旧い Center（mutation が無い）は「center を更新すると使えます」", async () => {
    const old = async () => {
      throw new GraphqlError('Cannot query field "stopSession" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
    };
    await assert.rejects(stopSessionWith(old, "pm1"), { message: STOP_NEEDS_UPDATE });
    assert.equal(STOP_NEEDS_UPDATE, "center を更新すると使えます");
  });
  test("他の失敗はそのまま", async () => {
    await assert.rejects(stopSessionWith(async () => { throw new Error("boom"); }, "pm1"), { message: "boom" });
  });
});


/** The button (`<UButton` / `<button`) holding `data-testid="<id>"`: from its start to its end. */
const buttonOf = (file: string, id: string): string => {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const at = src.indexOf(`data-testid="${id}"`);
  assert.ok(at >= 0, `${file} に ${id} が無い`);
  const start = Math.max(src.lastIndexOf("<UButton", at), src.lastIndexOf("<button", at));
  const ends = [src.indexOf("/>", at), src.indexOf("</UButton>", at), src.indexOf("</button>", at)].filter((i) => i >= 0);
  return src.slice(start, Math.min(...ends));
};
const iconsOf = (b: string): string[] => b.match(/i-lucide-[a-z0-9-]+/g) ?? [];

describe("止める釦の icon は割り込みと見分けられる", () => {
  const interrupts = [["components/conversation/Composer.vue", "composer-interrupt"], ["components/conversation/StatusBar.vue", "status-interrupt"]] as const;
  const stops = [["components/MainBoard.vue", "terminal-view-stop"], ["../web/app/components/PhoneSessionPage.vue", "session-stop"]] as const;
  test("止めるは i-lucide-power。割り込みの釦（入力欄・状態の帯）の icon とは違う", () => {
    assert.equal(STOP_ICON, "i-lucide-power");
    for (const [f, id] of interrupts) {
      const icons = iconsOf(buttonOf(f, id));
      assert.ok(icons.includes("i-lucide-square"), `${f} ${id} の割り込みは四角: ${icons.join(",")}`);
      assert.ok(!icons.includes(STOP_ICON), `${f} ${id} の割り込みに止めるの icon が無い`);
    }
  });
  test("desktop の一覧・端末の帯・phone の止める釦は STOP_ICON を使い、割り込みの四角を使わない", () => {
    for (const [f, id] of stops) {
      const b = buttonOf(f, id);
      assert.match(b, /:icon="STOP_ICON"/, `${f} ${id}`);
      assert.deepEqual(iconsOf(b), [], `${f} ${id} に別の icon の文字が無い`);
    }
  });
});

describe("一覧の行の釦は設定 + 1 つ", () => {
  test("行に止める釦を出さない（止めるは session の画面の釦）。止まった session は、スリープの位置に起こすを出す", () => {
    const src = readFileSync(new URL("../components/MainBoard.vue", import.meta.url), "utf8");
    assert.ok(!src.includes('data-testid="session-stop"'), "一覧の行に session-stop が無い");
    const sleep = buttonOf("components/MainBoard.vue", "session-sleep");
    assert.ok(src.includes('v-if="!fromConfig(g.name) && !wakeButtonShown(g)"'), "スリープは止まった session の行で隠れる");
    assert.ok(src.includes('v-else-if="!fromConfig(g.name) && wakeButtonShown(g)"'), "起こすはスリープの代わりに出る");
    assert.ok(sleep.includes("i-lucide-moon"));
  });
});

describe("止める間の 2 回押しの守り", () => {
  test("stopSession を送っている間は釦を押せない（題は「止めている」）。終われば戻る", () => {
    assert.deepEqual(stopButtonState(row(), true), { disabled: true, title: "止めている" });
    assert.equal(stopButtonState(row(), false).disabled, false);
  });
  test("送っている間に押しても確かめを出さない", () => {
    let asked = false;
    clickStop(row(), () => {}, () => (asked = true), true);
    assert.equal(asked, false);
  });
  test("送っている間の 2 回目の stop は送らず、終われば（成功・失敗とも）また送れる", async () => {
    const m = createStopMarks(new Map(), 1000);
    const sent: string[] = [];
    let release!: () => void;
    const send = (n: string) => m.run(n, () => (sent.push(n), new Promise<void>((r) => (release = r))));
    const first = send("pm1");
    assert.equal(m.has("pm1"), true);
    assert.equal(stopButtonState(row(), m.has("pm1")).disabled, true);
    assert.equal(await send("pm1"), false);
    assert.equal(await m.run("pm2", async () => void sent.push("pm2")), true, "ほかの session は止められる");
    assert.deepEqual(sent, ["pm1", "pm2"]);
    release();
    assert.equal(await first, true);
    assert.equal(m.has("pm1"), false);
    assert.equal(stopButtonState(row(), m.has("pm1")).disabled, false);
    await assert.rejects(m.run("pm1", async () => Promise.reject(new Error("x"))));
    assert.equal(m.has("pm1"), false);
  });
  test("押して確かめた後、送っている間は 2 回目を押しても送られない（画面の流れ）", async () => {
    const m = createStopMarks(new Map(), 1000);
    const sent: string[] = [];
    let release!: () => void;
    const stop = (n: string) => m.run(n, () => (sent.push(n), new Promise<void>((r) => (release = r))));
    let go: (() => void) | undefined;
    const ask = (_n: string, _m: string, p: () => void) => (go = p);
    clickStop(row(), stop, ask, m.has("pm1"));
    go!();
    go = undefined;
    clickStop(row(), stop, ask, m.has("pm1"));
    assert.equal(go, undefined, "2 回目は確かめも出ない");
    release();
    await new Promise((r) => setTimeout(r, 0));
    clickStop(row(), stop, ask, m.has("pm1"));
    assert.ok(go, "終われば押せる");
    assert.deepEqual(sent, ["pm1"]);
  });
  test("送りが戻らなくても、上限の後はまた押せる", async () => {
    const m = createStopMarks(new Map(), 30);
    void m.run("pm1", () => new Promise<void>(() => {}));
    assert.equal(m.has("pm1"), true);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(m.has("pm1"), false);
  });
});

describe("PC の会話の bar の止める・起こす", () => {
  const board = readFileSync(new URL("../components/MainBoard.vue", import.meta.url), "utf8");
  test("会話の session の bar に止める釦（確かめの後に stopSession）が在り、STOP_ICON を使う", () => {
    const b = buttonOf("components/MainBoard.vue", "conversation-stop");
    assert.match(b, /:icon="STOP_ICON"/);
    assert.match(b, /clickStop\(selectedGroup, stop, askStop, stopping\(selectedGroup\.name\)\)/);
    assert.match(b, /stopButtonState\(selectedGroup, stopping\(selectedGroup\.name\)\)\.disabled/);
    assert.ok(board.includes("<SessionBar") && board.indexOf("conversation-stop") > board.indexOf("<SessionBar"), "SessionBar の中");
  });
  test("止まった session では同じ位置に起こす（restartSession の wakeStopped）が出て、止めるは出ない", () => {
    const b = buttonOf("components/MainBoard.vue", "conversation-wake");
    assert.match(b, /wakeStopped\(selectedGroup\.name\)/);
    assert.ok(board.includes('v-if="!wakeButtonShown(selectedGroup)"'), "止める側は止まった時に隠れる");
    const bar = readFileSync(new URL("../components/SessionBar.vue", import.meta.url), "utf8");
    assert.match(bar, /<slot v-if="!phone" name="actions" \/>/);
  });
});
