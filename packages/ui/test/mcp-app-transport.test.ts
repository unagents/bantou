// #290: the Host's end of the messages with the Sandbox: the source window and, on the web, the exact origin in both directions.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { mcpAppFrameTransport } from "../api/mcp-app-transport";

const ORIGIN = "https://bantou.example:8443";
const note = { jsonrpc: "2.0" as const, method: "ui/notifications/sandbox-proxy-ready", params: {} };
const g = globalThis as { window?: unknown };
let saved: unknown;
let bus: EventTarget;
beforeEach(() => {
  saved = g.window;
  g.window = bus = new EventTarget();
});
afterEach(() => void (g.window = saved));

function frame() {
  const sent: unknown[][] = [];
  return { sent, win: { postMessage: (...a: unknown[]) => void sent.push(a) } as unknown as Window };
}
const say = (source: unknown, origin: string) => bus.dispatchEvent(Object.assign(new Event("message", { cancelable: true }), { source, origin, data: note }));

test("the web: only the Sandbox window at the Sandbox origin is heard, and nothing is sent to another origin", async () => {
  const { win, sent } = frame();
  const t = mcpAppFrameTransport(win, ORIGIN);
  let heard = 0;
  t.onmessage = () => void heard++;
  await t.start();
  for (const [source, origin] of [[win, "https://bantou.example"], [win, "null"], [win, "http://bantou.example:8443"], [win, "https://evil.example"], [{}, ORIGIN]] as const) say(source, origin);
  assert.equal(heard, 0);
  say(win, ORIGIN);
  assert.equal(heard, 1);
  await t.send(note);
  assert.deepEqual(sent, [[note, ORIGIN]]);
  await t.close();
  say(win, ORIGIN);
  assert.equal(heard, 1);
});

test("the web: a message of another window is left to its own listeners", async () => {
  const { win } = frame();
  const t = mcpAppFrameTransport(win, ORIGIN);
  await t.start();
  let other = 0;
  bus.addEventListener("message", () => void other++);
  say({}, "https://elsewhere.example");
  assert.equal(other, 1);
  await t.close();
});

test("the web: the Sandbox page's word of a press is given to the Host and is not a message of the protocol", async () => {
  const { win } = frame();
  const pressed: unknown[] = [];
  const t = mcpAppFrameTransport(win, ORIGIN, (id, press) => pressed.push([id, press]));
  let heard = 0;
  t.onmessage = () => void heard++;
  await t.start();
  const press = (source: unknown, origin: string) => bus.dispatchEvent(Object.assign(new Event("message"), { source, origin, data: { jsonrpc: "2.0", method: "ui/notifications/sandbox-user-activation", params: { id: 7, press: 3 } } }));
  press({}, ORIGIN);
  press(win, "https://bantou.example");
  assert.deepEqual(pressed, []);
  press(win, ORIGIN);
  assert.deepEqual([pressed, heard], [[[7, 3]], 0]);
  await t.close();
});

test("the desktop: the source window alone, as before", async () => {
  const { win, sent } = frame();
  const t = mcpAppFrameTransport(win, null);
  let heard = 0;
  t.onmessage = () => void heard++;
  await t.start();
  say(win, "mcpappsandbox://localhost");
  say({}, "mcpappsandbox://localhost");
  assert.equal(heard, 1);
  await t.send(note);
  assert.deepEqual(sent, [[note, "*"]]);
  await t.close();
});
