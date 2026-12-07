// The confirmation screen of the update (ui/update.js) run as it is against a stand-in DOM and app.
// Run: node --test packages/center-app/test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../ui/update.js", import.meta.url), "utf8");
const HTML = readFileSync(new URL("../ui/update.html", import.meta.url), "utf8");

function element(attributes = "") {
  const listeners = {};
  return {
    hidden: /\shidden\b/.test(attributes),
    disabled: /\sdisabled\b/.test(attributes),
    checked: false,
    textContent: "",
    children: [],
    replaceChildren(...c) {
      this.children = c;
    },
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    // like a browser: a disabled button does nothing
    click() {
      return this.disabled ? undefined : listeners.click();
    },
    // the user's click on a checkbox
    check(on) {
      if (this.disabled) return;
      this.checked = on;
      listeners.change();
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

// Starts the screen. `views`: what update_load gives, call by call (the last one stays); an Error is thrown.
// `start`: what update_start does. `progress`: what update_progress gives, call by call.
async function screen({ views, start = () => null, progress = [{ busy: false, text: "失敗 0.1.81（x）" }] }) {
  // The elements of the page itself: an id the page does not have is null, as in a browser.
  const els = {};
  for (const m of HTML.matchAll(/<\w+([^>]*)\sid="([^"]+)"([^>]*)>/g)) els[m[2]] = element(m[1] + m[3]);
  const calls = [];
  const next = (list) => (list.length > 1 ? list.shift() : list[0]);
  const invoke = async (cmd, args) => {
    calls.push(args ? [cmd, JSON.parse(JSON.stringify(args))] : [cmd]); // as the IPC carries it (and out of the vm realm)
    if (cmd === "update_load") {
      const v = next(views);
      if (v instanceof Error) throw v.message;
      return v;
    }
    if (cmd === "update_start") return start();
    if (cmd === "update_progress") return next(progress);
    if (cmd === "update_close") return null;
    throw new Error("unknown command " + cmd);
  };
  vm.runInNewContext(SOURCE, {
    window: { __TAURI__: { core: { invoke } } },
    document: { getElementById: (id) => els[id] ?? null, createElement: () => element() },
    setTimeout: (fn) => setTimeout(fn, 0),
  });
  await settle();
  return { els, calls, started: () => calls.filter(([c]) => c === "update_start").map(([, a]) => a) };
}

const IDLE = { host: "test-mac", from: "0.1.80", to: "0.1.81", working: [], workingError: null, needsStopOk: false };
const WORKING = {
  ...IDLE,
  working: [{ name: "a", state: "作業中" }, { name: "b", state: "状態が分からない" }],
  needsStopOk: true,
};
const UNKNOWN = { ...IDLE, workingError: "center に通信できない", needsStopOk: true };

test("the page says which Mac, which versions, and that every session stops", async () => {
  const { els } = await screen({ views: [IDLE] });
  assert.equal(els.confirm.hidden, false);
  assert.equal(els.loading.hidden, true);
  assert.equal(els.host.textContent, "test-mac");
  assert.equal(els.from.textContent, "0.1.80");
  assert.equal(els.to.textContent, "0.1.81");
  assert.match(HTML, /全 session が止まって戻ります（約 40 秒）/);
  assert.match(HTML, />更新する<\/button>/);
  assert.match(HTML, />やめる<\/button>/);
  assert.match(HTML, /<label for="stop-ok">作業中の session が止まってよい<\/label>/);
});

test("with no session at work, one press starts the update to the version shown", async () => {
  const { els, started } = await screen({ views: [IDLE] });
  assert.equal(els["stop-ok-row"].hidden, true);
  assert.equal(els["no-working"].hidden, false);
  assert.equal(els["working-box"].hidden, true);
  assert.equal(els.start.disabled, false);
  await els.start.click();
  assert.deepEqual(started(), [{ version: "0.1.81", stopOk: false }]);
});

test("with a session at work, the update cannot be pressed until the checkbox is set", async () => {
  const { els, started } = await screen({ views: [WORKING] });
  assert.deepEqual(els.working.children.map((li) => li.textContent), ["a（作業中）", "b（状態が分からない）"]);
  assert.equal(els["working-box"].hidden, false);
  assert.equal(els["no-working"].hidden, true);
  assert.equal(els["stop-ok-row"].hidden, false);
  assert.equal(els.start.disabled, true);
  await els.start.click();
  els["stop-ok"].check(true);
  assert.equal(els.start.disabled, false);
  els["stop-ok"].check(false);
  assert.equal(els.start.disabled, true);
  await els.start.click();
  assert.deepEqual(started(), []);
  els["stop-ok"].check(true);
  await els.start.click();
  assert.deepEqual(started(), [{ version: "0.1.81", stopOk: true }]);
});

test("when the sessions at work cannot be found out, it is said, and the checkbox is needed too", async () => {
  const { els, started } = await screen({ views: [UNKNOWN] });
  assert.equal(els["working-error"].hidden, false);
  assert.equal(els["working-error"].textContent, "作業中の session を確かめられない: center に通信できない");
  assert.equal(els["no-working"].hidden, true);
  assert.equal(els.start.disabled, true);
  els["stop-ok"].check(true);
  await els.start.click();
  assert.deepEqual(started(), [{ version: "0.1.81", stopOk: true }]);
});

test("nothing can be pressed before the center was asked, or when there is nothing to update to", async () => {
  assert.match(HTML, /<button type="button" id="start" disabled>/);
  assert.match(HTML, /<div id="confirm" hidden>/);
  for (const v of [{ ...IDLE, to: null }, new Error("x")]) {
    const { els, started } = await screen({ views: [v] });
    assert.equal(els.confirm.hidden, true);
    assert.equal(els.start.disabled, true);
    assert.equal(els[v instanceof Error ? "error" : "message"].hidden, false);
    await els.start.click();
    assert.deepEqual(started(), []);
  }
});

test("やめる closes the window and starts nothing", async () => {
  const { els, calls } = await screen({ views: [WORKING] });
  await els.close.click();
  assert.deepEqual(calls, [["update_load"], ["update_close"]]);
});

test("a session that began to work meanwhile is shown and has to be confirmed", async () => {
  const refuse = () => Promise.reject({ again: true, message: "もう 1 度確かめる" });
  const { els, started } = await screen({ views: [IDLE, WORKING], start: refuse });
  els["stop-ok"].checked = true; // left over from before (a reload can keep it): it does not answer the new list
  await els.start.click();
  assert.equal(started().length, 1);
  assert.equal(els.error.textContent, "もう 1 度確かめる");
  assert.equal(els.confirm.hidden, false);
  assert.equal(els.working.children.length, 2);
  assert.equal(els["stop-ok"].checked, false);
  assert.equal(els.start.disabled, true);
});

test("a refusal shows the reason, and the update can be pressed again", async () => {
  const { els } = await screen({ views: [IDLE], start: () => Promise.reject({ message: "更新の途中" }) });
  await els.start.click();
  assert.equal(els.error.textContent, "更新の途中");
  assert.equal(els.error.hidden, false);
  assert.equal(els.start.disabled, false);
});

test("a second press while the first is under way starts nothing", async () => {
  let done;
  const { els, started } = await screen({ views: [IDLE], start: () => new Promise((r) => (done = r)) });
  const first = els.start.click();
  assert.equal(els.start.disabled, true);
  els.start.click();
  done(null);
  await first;
  assert.equal(started().length, 1);
});

test("after the start the stages are shown, and the result of an update that did not stop the center", async () => {
  const texts = [];
  const progress = [{ busy: true, text: "0.1.81 への更新の途中（取得）" }, { busy: true, text: "0.1.81 への更新の途中（検査）" }, { busy: false, text: "失敗 0.1.81（sha256 が違う）" }];
  const { els } = await screen({ views: [IDLE], progress });
  let text = "";
  Object.defineProperty(els.message, "textContent", { get: () => text, set: (v) => texts.push((text = v)) });
  await els.start.click();
  assert.equal(els.confirm.hidden, true);
  assert.equal(els.close.textContent, "閉じる");
  assert.ok(texts[0].includes("（取得）") && texts[1].includes("（検査）"), texts.join("\n"));
  assert.equal(text, "更新の結果: 失敗 0.1.81（sha256 が違う）");
  assert.equal(els.message.hidden, false);
});
