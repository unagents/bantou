// The settings screen (ui/settings.js) run as it is against a stand-in DOM and app: what it sends to settings_save.
// Run: node --test packages/center-app/test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../ui/settings.js", import.meta.url), "utf8");

function element(tag) {
  const listeners = {};
  return {
    tag,
    hidden: false,
    disabled: false,
    checked: false,
    textContent: "",
    _value: "",
    get value() {
      return this._value;
    },
    // like an <input type="text">: line breaks are dropped
    set value(v) {
      this._value = tag === "input" ? String(v).replace(/[\r\n]/g, "") : String(v);
    },
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    click() {
      return listeners.click();
    },
  };
}

// Starts the screen on `values` (what settings_load gives). Returns the elements and the inputs sent to settings_save.
async function screen(values) {
  const els = {};
  for (const id of ["workspace", "claude", "port", "publicHost", "token", "token-remove"]) els[id] = element("input");
  els.keyRanges = element("textarea");
  for (const id of ["form", "load-error", "token-state", "token-remove-row", "confirm", "buttons", "save", "save-restart",
    "confirm-ok", "confirm-cancel", "message", "save-error"]) els[id] = element("div");
  for (const f of ["workspace", "claude", "port", "keyRanges", "publicHost", "token"]) els["error-" + f] = element("div");
  const sent = [];
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "settings_load") return values;
    if (cmd === "settings_save") {
      sent.push(JSON.parse(JSON.stringify(args.input))); // as the IPC carries it (and out of the vm realm)
      return null;
    }
    if (cmd === "center_restart") return null;
    throw new Error("unknown command " + cmd);
  };
  const context = {
    window: { __TAURI__: { core: { invoke } } },
    document: {
      getElementById: (id) => els[id],
      querySelectorAll: () => Object.values(els),
    },
  };
  vm.runInNewContext(SOURCE, context);
  await settle();
  return { els, sent, calls };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

const VALUES = {
  workspace: "  /w  ",
  claude: "/c",
  port: "", // a port the screen cannot show (e.g. the string "7910" in the file)
  keyRanges: "10.0.0.0/8\n127.0.0.1",
  publicHost: "h.example",
  tokenSet: true,
};

test("a save with nothing changed sends no field", async () => {
  const { els, sent } = await screen(VALUES);
  await els.save.click();
  assert.deepEqual(sent, [{ tokenAction: "keep" }]);
});

test("only the changed fields are sent", async () => {
  const { els, sent } = await screen(VALUES);
  els.publicHost.value = "new.example";
  els.port.value = "7920";
  await els.save.click();
  assert.deepEqual(sent, [{ port: "7920", publicHost: "new.example", tokenAction: "keep" }]);
});

test("an emptied field is sent as empty (removed); a field changed back is not sent", async () => {
  const { els, sent } = await screen(VALUES);
  els.workspace.value = "";
  els.claude.value = "/other";
  els.claude.value = "/c";
  await els.save.click();
  assert.deepEqual(sent, [{ workspace: "", tokenAction: "keep" }]);
});

test("the token is handled as before", async () => {
  const { els, sent } = await screen(VALUES);
  els.token.value = "abcdefghijklmnop";
  await els.save.click();
  els["token-remove"].checked = true;
  await els.save.click();
  assert.deepEqual(sent, [{ tokenAction: "set", token: "abcdefghijklmnop" }, { tokenAction: "remove" }]);
});

test("save and restart sends only the changed fields too", async () => {
  const { els, sent, calls } = await screen(VALUES);
  els.keyRanges.value = "192.168.1.0/24";
  els["save-restart"].click();
  await els["confirm-ok"].click();
  assert.deepEqual(sent, [{ keyRanges: "192.168.1.0/24", tokenAction: "keep" }]);
  assert.equal(calls.at(-1), "center_restart");
});

test("a value an input cannot hold as it is (a line break) is not sent unless changed", async () => {
  const { els, sent } = await screen({ ...VALUES, workspace: "/a\n/b" });
  await els.save.click();
  assert.deepEqual(sent, [{ tokenAction: "keep" }]);
});
